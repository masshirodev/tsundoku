import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
	NETWORK_SAMPLES,
	SAMPLE_ORIGIN,
	staticFiles,
	WORKER_PATHS,
	type WorkerPath
} from './helpers/worker-paths';

/**
 * A route stub on a path the self-hosted service worker answers runs with the
 * worker blocked (doc/TESTING.md, "The service worker is allowed everywhere
 * it isn't in the way…"): once the worker claims the page, it answers out of
 * `page.route`'s sight, and the case passes or fails by chance. A sweep made
 * the rule true once and the next day's commit put a stub back outside a
 * block, so it is held here, read from every e2e file with the TypeScript
 * parser, on every unit run.
 *
 * The worker's paths are `tests/helpers/worker-paths.ts`' table, held against
 * the worker's own `fetch` handler below. A stub is followed through the
 * helpers that hold it to each place they are called, across modules, and
 * through a function run where it stands (a `new Promise` executor, an IIFE);
 * one whose calls cannot be followed (an object's method) is read where it is
 * written, and needs a block there. Its matcher is read through consts and
 * imports; its page to the context that made it;
 * and the block to the innermost `use` around the case, a describe's or the
 * file's, through consts and spreads. A context made inside a case or a hook
 * takes that `use` too unless its own options name `serviceWorkers`
 * (Playwright 1.63 applies the case's options to every context made while it
 * runs: `node_modules/playwright/lib/index.js`, `runBeforeCreateBrowserContext`).
 */

// ---------------------------------------------------------------------------
// Playwright's own URL matcher, so a glob means here what it means to `route`.

type UrlMatch = string | RegExp | ((url: URL) => boolean);
const { iso } = createRequire(import.meta.url)('playwright-core/lib/coreBundle') as {
	iso: { urlMatches: (base: string | undefined, url: string, match: UrlMatch) => boolean };
};
const urlMatches = (match: UrlMatch, url: string) => iso.urlMatches(SAMPLE_ORIGIN, url, match);

// ---------------------------------------------------------------------------
// The worker's handler, parsed.

const WORKER = 'src/service-worker.ts';

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

const isWeb = (e: ts.Expression): boolean => {
	e = ts.isParenthesizedExpression(e) ? e.expression : e;
	if (ts.isIdentifier(e)) return e.text === 'web';
	return (
		ts.isBinaryExpression(e) &&
		e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
		isWeb(e.left)
	);
};

const isNotWeb = (e: ts.Expression) =>
	ts.isPrefixUnaryExpression(e) &&
	e.operator === ts.SyntaxKind.ExclamationToken &&
	ts.isIdentifier(e.operand) &&
	e.operand.text === 'web';

const callsRespondWith = (node: ts.Node): boolean =>
	(ts.isCallExpression(node) &&
		ts.isPropertyAccessExpression(node.expression) &&
		node.expression.name.text === 'respondWith') ||
	(ts.forEachChild(node, callsRespondWith) ?? false);

/** Whether a statement answers a request in the self-hosted app: a `respondWith` no `web` guards. */
const answersSelfHosted = (stmt: ts.Statement): boolean => {
	if (ts.isBlock(stmt)) {
		for (const s of stmt.statements) {
			// `if (!web) return;`: the rest of the block is the web edition's.
			if (ts.isIfStatement(s) && isNotWeb(s.expression) && ts.isReturnStatement(s.thenStatement))
				return false;
			if (answersSelfHosted(s)) return true;
		}
		return false;
	}
	if (ts.isIfStatement(stmt)) {
		if (isWeb(stmt.expression))
			return stmt.elseStatement ? answersSelfHosted(stmt.elseStatement) : false;
		return (
			answersSelfHosted(stmt.thenStatement) ||
			(stmt.elseStatement ? answersSelfHosted(stmt.elseStatement) : false)
		);
	}
	return !ts.isReturnStatement(stmt) && callsRespondWith(stmt);
};

const orLeaves = (e: ts.Expression): ts.Expression[] => {
	e = ts.isParenthesizedExpression(e) ? e.expression : e;
	return ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.BarBarToken
		? [...orLeaves(e.left), ...orLeaves(e.right)]
		: [e];
};

type HandlerTest = { text: string; node: ts.Expression };

/** Each test the handler makes before a branch that answers in the self-hosted app. */
const handlerTests = (source: string): HandlerTest[] => {
	const sf = ts.createSourceFile(WORKER, source, ts.ScriptTarget.Latest, true);
	let handler: ts.Block | undefined;
	const find = (n: ts.Node) => {
		if (
			!handler &&
			ts.isCallExpression(n) &&
			ts.isPropertyAccessExpression(n.expression) &&
			n.expression.name.text === 'addEventListener' &&
			ts.isStringLiteral(n.arguments[0]) &&
			n.arguments[0].text === 'fetch'
		) {
			const fn = n.arguments[1];
			if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isBlock(fn.body))
				handler = fn.body;
		}
		ts.forEachChild(n, find);
	};
	find(sf);
	if (!handler) throw new Error(`${WORKER}: no fetch handler`);
	return handler.statements
		.filter(ts.isIfStatement)
		.filter((s) => !isWeb(s.expression) && answersSelfHosted(s.thenStatement))
		.flatMap((s) => orLeaves(s.expression))
		.map((node) => ({ text: squash(node.getText(sf)), node }));
};

const regexOf = (literal: string) => {
	const end = literal.lastIndexOf('/');
	return new RegExp(literal.slice(1, end), literal.slice(end + 1));
};

/** Where `yarn run build` writes `/_app/immutable/`, when a build is at hand. */
const BUILT = 'build/client/_app/immutable';

const IMMUTABLE_PREFIX = (() => {
	const source = readFileSync('src/lib/cache/kept-shells.ts', 'utf8');
	const found = /export const IMMUTABLE = '([^']+)'/.exec(source);
	if (!found) throw new Error('src/lib/cache/kept-shells.ts: no IMMUTABLE');
	return found[1];
})();

/**
 * A handler test, run on a path. `ASSETS` is the build's files (all under
 * `/_app/immutable/`) and `static/` but its dictionary, as the worker builds
 * it from `$service-worker`; a navigation is told by the request's mode, which
 * no URL carries.
 */
const runTest = (test: ts.Expression, path: string, statics: Set<string>): boolean => {
	if (ts.isBinaryExpression(test) && test.getText().startsWith('req.mode')) return false;
	if (ts.isCallExpression(test) && ts.isPropertyAccessExpression(test.expression)) {
		const target = test.expression.expression;
		const method = test.expression.name.text;
		const arg = test.arguments[0];
		if (method === 'test' && ts.isRegularExpressionLiteral(target))
			return regexOf(target.text).test(path);
		if (ts.isIdentifier(target) && target.text === 'ASSETS' && method === 'has')
			return path.startsWith(IMMUTABLE_PREFIX) || (statics.has(path) && !path.startsWith('/dict/'));
		if (ts.isIdentifier(target) && target.text === 'path' && arg) {
			const value = ts.isStringLiteral(arg)
				? arg.text
				: ts.isIdentifier(arg) && arg.text === 'IMMUTABLE'
					? IMMUTABLE_PREFIX
					: undefined;
			if (value !== undefined && method === 'startsWith') return path.startsWith(value);
			if (value !== undefined && method === 'endsWith') return path.endsWith(value);
		}
	}
	throw new Error(
		`${WORKER}: the spec cannot run the handler's test \`${test.getText()}\`: teach runTest it`
	);
};

// ---------------------------------------------------------------------------
// The walk over the e2e files.

type Files = Map<string, string>;

type Program = {
	files: Map<string, ts.SourceFile>;
	tests: Map<string, Set<string>>;
	imports: Map<string, Map<string, { file: string; name: string }>>;
};

const resolveImport = (from: string, spec: string, files: Files): string | undefined => {
	if (!spec.startsWith('.')) return undefined;
	const base = posix.normalize(posix.join(posix.dirname(from), spec));
	return [base, `${base}.ts`, `${base}/index.ts`].find((p) => p.endsWith('.ts') && files.has(p));
};

/**
 * Whether a module's `test` is Playwright's. `@playwright/test` itself, a module
 * of the walk whose own `test` is one (its `test.extend(…)`, or a re-export,
 * as `tests/helpers/hydrated.ts` re-exports `tests/fixtures.ts`'), and, for a
 * module the walk was not given, one named `fixtures`.
 */
const isTestModule = (spec: string) =>
	spec === '@playwright/test' || /(^|\/)fixtures(\.ts)?$/.test(spec);

const programOf = (files: Files): Program => {
	const program: Program = { files: new Map(), tests: new Map(), imports: new Map() };
	/** Each file's names that are a test object, and the names it exports one under. */
	const exported = new Map<string, Set<string>>();
	for (const [file, source] of files) {
		program.files.set(file, ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
		program.tests.set(file, new Set());
		exported.set(file, new Set());
	}
	// Until nothing changes: a module's test object can come from another's.
	for (let changed = true; changed;) {
		changed = false;
		const add = (set: Set<string>, name: string) => {
			if (set.has(name)) return;
			set.add(name);
			changed = true;
		};
		for (const [file, sf] of program.files) {
			const tests = program.tests.get(file)!;
			const exports = exported.get(file)!;
			const imports = new Map<string, { file: string; name: string }>();
			const isTestOf = (spec: string, name: string) => {
				const target = resolveImport(file, spec, files);
				return target ? exported.get(target)!.has(name) : name === 'test' && isTestModule(spec);
			};
			for (const stmt of sf.statements) {
				if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
					const spec = stmt.moduleSpecifier.text;
					const named = stmt.importClause?.namedBindings;
					if (!named || !ts.isNamedImports(named)) continue;
					const target = resolveImport(file, spec, files);
					for (const el of named.elements) {
						const original = (el.propertyName ?? el.name).text;
						if (isTestOf(spec, original)) add(tests, el.name.text);
						if (target) imports.set(el.name.text, { file: target, name: original });
					}
				}
				// `export { test } from '../fixtures'`, and `export { test }`.
				if (
					ts.isExportDeclaration(stmt) &&
					stmt.exportClause &&
					ts.isNamedExports(stmt.exportClause)
				) {
					const spec =
						stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
							? stmt.moduleSpecifier.text
							: undefined;
					for (const el of stmt.exportClause.elements) {
						const original = (el.propertyName ?? el.name).text;
						if (spec ? isTestOf(spec, original) : tests.has(original)) add(exports, el.name.text);
					}
				}
				// `const plain = test.extend(…)` is a test object too.
				if (ts.isVariableStatement(stmt)) {
					const isExport = (ts.getModifiers(stmt) ?? []).some(
						(m) => m.kind === ts.SyntaxKind.ExportKeyword
					);
					for (const d of stmt.declarationList.declarations) {
						const init = d.initializer && unwrap(d.initializer);
						if (
							ts.isIdentifier(d.name) &&
							init &&
							ts.isCallExpression(init) &&
							ts.isPropertyAccessExpression(init.expression) &&
							init.expression.name.text === 'extend' &&
							ts.isIdentifier(init.expression.expression) &&
							tests.has(init.expression.expression.text)
						) {
							add(tests, d.name.text);
							if (isExport) add(exports, d.name.text);
						}
					}
				}
			}
			program.imports.set(file, imports);
		}
	}
	return program;
};

function unwrap(e: ts.Expression): ts.Expression {
	while (
		ts.isParenthesizedExpression(e) ||
		ts.isAwaitExpression(e) ||
		ts.isNonNullExpression(e) ||
		ts.isAsExpression(e) ||
		ts.isTypeAssertionExpression(e) ||
		ts.isSatisfiesExpression(e)
	)
		e = e.expression;
	return e;
}

type Fn = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration;
const isFn = (n: ts.Node): n is Fn =>
	ts.isArrowFunction(n) ||
	ts.isFunctionExpression(n) ||
	ts.isFunctionDeclaration(n) ||
	ts.isMethodDeclaration(n);

type CallKind = 'case' | 'hook' | 'describe' | 'use' | 'step';

const callKind = (call: ts.CallExpression, program: Program): CallKind | null => {
	const path: string[] = [];
	let e: ts.Expression = call.expression;
	while (ts.isPropertyAccessExpression(e)) {
		path.unshift(e.name.text);
		e = e.expression;
	}
	if (!ts.isIdentifier(e)) return null;
	if (!program.tests.get(call.getSourceFile().fileName)?.has(e.text)) return null;
	const hasFn = call.arguments.some(isFn);
	if (path.length === 0) return hasFn ? 'case' : null;
	if (path[0] === 'describe') return path.includes('configure') ? null : 'describe';
	if (['only', 'skip', 'fixme', 'fail', 'slow'].includes(path[0]) && path.length === 1)
		return hasFn ? 'case' : null;
	if (['beforeEach', 'afterEach', 'beforeAll', 'afterAll'].includes(path[0])) return 'hook';
	if (path[0] === 'use') return 'use';
	if (path[0] === 'step') return 'step';
	return null;
};

const titleOf = (call: ts.CallExpression, program: Program): string => {
	const first = call.arguments[0];
	if (first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)))
		return first.text;
	if (first && ts.isTemplateExpression(first)) return squash(first.getText());
	if (callKind(call, program) === 'hook' && ts.isPropertyAccessExpression(call.expression))
		return call.expression.name.text;
	return squash(call.expression.getText());
};

/** Where a function sits: the callback of a case or hook, a helper, or neither. */
type Frame =
	| { kind: 'root'; fn: Fn; call: ts.CallExpression }
	/**
	 * A helper: a function the walk finds by its name, or, with `untraced`
	 * saying why, one whose calls it cannot follow (an object's method, a
	 * function stored in a property or passed nameless).
	 */
	| { kind: 'helper'; fn: Fn; name?: string; untraced?: string }
	| { kind: 'module'; sf: ts.SourceFile };

/** The function as its parent sees it: through the parentheses around it. */
const outerOf = (fn: Fn): ts.Node => {
	let n: ts.Node = fn;
	while (n.parent && ts.isParenthesizedExpression(n.parent)) n = n.parent;
	return n;
};

/**
 * How a function is reached from the code around it: as an argument of a call
 * (a case's callback, a step, a handler), run where it stands (an executor
 * `new Promise` runs at once, an IIFE), or neither: a helper.
 */
const placeOf = (fn: Fn): { call: ts.CallExpression } | 'here' | undefined => {
	const outer = outerOf(fn);
	const p = outer.parent;
	if (!p) return undefined;
	if (ts.isCallExpression(p) && p.arguments.includes(outer as ts.Expression)) return { call: p };
	if (ts.isCallExpression(p) && p.expression === outer) return 'here';
	if (ts.isNewExpression(p) && p.arguments?.includes(outer as ts.Expression)) return 'here';
	return undefined;
};

/** A helper's name, when the walk can find its calls by it; else why not. */
const helperOf = (fn: Fn): { name: string } | { untraced: string } => {
	if (ts.isFunctionDeclaration(fn) && fn.name) return { name: fn.name.text };
	const outer = outerOf(fn);
	const p = outer.parent;
	if (p && ts.isVariableDeclaration(p) && p.initializer === outer && ts.isIdentifier(p.name))
		return { name: p.name.text };
	const named = (n: ts.PropertyName | undefined) =>
		n && (ts.isIdentifier(n) || ts.isStringLiteral(n)) ? `\`${n.text}\`` : 'it';
	if (ts.isMethodDeclaration(fn))
		return {
			untraced: `${named(fn.name)} is ${ts.isClassLike(fn.parent) ? 'a class’s' : 'an object’s'} method`
		};
	if (p && (ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)))
		return { untraced: `${named(p.name)} is a function stored in a property` };
	return {
		untraced: `a function with no name, ${p ? `in ${ts.SyntaxKind[p.kind]}` : 'alone'}`
	};
};

const helperFrame = (fn: Fn): Extract<Frame, { kind: 'helper' }> => ({
	kind: 'helper',
	fn,
	...helperOf(fn)
});

const frameOf = (node: ts.Node, program: Program): Frame => {
	for (let n = node.parent; n; n = n.parent) {
		if (!isFn(n)) continue;
		const place = placeOf(n);
		if (place === 'here') continue; // run where it stands, inside whatever holds it
		if (place) {
			const kind = callKind(place.call, program);
			if (kind === 'case' || kind === 'hook') return { kind: 'root', fn: n, call: place.call };
			if (kind === 'describe') return { kind: 'module', sf: node.getSourceFile() };
			continue; // a callback inside the case: a step, a handler, a `.map`
		}
		return helperFrame(n);
	}
	return { kind: 'module', sf: node.getSourceFile() };
};

/** The case or hook a node sits in, as written, through any function around it. */
const lexicalRoot = (node: ts.Node, program: Program): ts.CallExpression | undefined => {
	for (let n = node.parent; n; n = n.parent) {
		if (!isFn(n)) continue;
		const place = placeOf(n);
		if (place && place !== 'here' && ['case', 'hook'].includes(callKind(place.call, program) ?? ''))
			return place.call;
	}
	return undefined;
};

const isExported = (fn: Fn): boolean => {
	const mods = (n: ts.Node) => (ts.canHaveModifiers(n) ? (ts.getModifiers(n) ?? []) : []);
	if (mods(fn).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return true;
	const stmt = fn.parent?.parent?.parent;
	return (
		!!stmt &&
		ts.isVariableStatement(stmt) &&
		mods(stmt).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
	);
};

/** Each place a helper is named: a call, or a use as a value (a case's callback, a reference passed on). */
const sitesOf = (frame: Extract<Frame, { kind: 'helper' }>, program: Program): ts.Identifier[] => {
	if (!frame.name) return [];
	const home = frame.fn.getSourceFile().fileName;
	const declared = (id: ts.Identifier) =>
		(ts.isFunctionDeclaration(id.parent) ||
			ts.isVariableDeclaration(id.parent) ||
			ts.isMethodDeclaration(id.parent)) &&
		id.parent.name === id;
	const where: { file: string; local: string }[] = [{ file: home, local: frame.name }];
	if (isExported(frame.fn))
		for (const [file, imports] of program.imports)
			for (const [local, from] of imports)
				if (from.file === home && from.name === frame.name) where.push({ file, local });
	const ids: ts.Identifier[] = [];
	for (const { file, local } of where) {
		const visit = (n: ts.Node) => {
			if (
				ts.isIdentifier(n) &&
				n.text === local &&
				!declared(n) &&
				!ts.isImportSpecifier(n.parent) &&
				!(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
				!(ts.isPropertyAssignment(n.parent) && n.parent.name === n)
			)
				ids.push(n);
			ts.forEachChild(n, visit);
		};
		visit(program.files.get(file)!);
	}
	return ids;
};

/** What a helper's parameter, or a root's fixture, was given. */
type Bound = { expr: ts.Expression; env: Env } | { unread: string } | { fixture: string };

type Env = {
	frame: Frame;
	/** A helper's parameters, by name, as one call site gives them. */
	args?: Map<string, Bound>;
	/** A helper used as a value: what it is given cannot be read. */
	unread?: string;
	parent?: Env;
};

const MAX_DEPTH = 8;

const envsOf = (frame: Frame, program: Program, depth = 0): Env[] => {
	if (frame.kind !== 'helper') return [{ frame }];
	if (depth > MAX_DEPTH) return [{ frame, unread: 'helpers nested past the walk’s depth' }];
	if (frame.untraced) return [{ frame, unread: frame.untraced }];
	const envs: Env[] = [];
	for (const id of sitesOf(frame, program)) {
		const call = id.parent;
		if (ts.isCallExpression(call) && call.expression === id) {
			for (const callerEnv of envsOf(frameOf(call, program), program, depth + 1)) {
				const args = new Map<string, Bound>();
				frame.fn.parameters.forEach((param, i) => {
					const given = call.arguments[i];
					if (ts.isIdentifier(param.name)) {
						if (given) args.set(param.name.text, { expr: given, env: callerEnv });
						else if (param.initializer)
							args.set(param.name.text, { expr: param.initializer, env: callerEnv });
						else args.set(param.name.text, { unread: 'not passed' });
					} else if (ts.isObjectBindingPattern(param.name)) {
						const obj = given && unwrap(given);
						for (const el of param.name.elements) {
							if (!ts.isIdentifier(el.name)) continue;
							const key = (
								el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName : el.name
							).text;
							const prop =
								obj && ts.isObjectLiteralExpression(obj)
									? obj.properties.find(
											(p) => p.name && ts.isIdentifier(p.name) && p.name.text === key
										)
									: undefined;
							if (prop && ts.isPropertyAssignment(prop))
								args.set(el.name.text, { expr: prop.initializer, env: callerEnv });
							else if (prop && ts.isShorthandPropertyAssignment(prop))
								args.set(el.name.text, { expr: prop.name, env: callerEnv });
							else args.set(el.name.text, { unread: 'a destructured parameter' });
						}
					}
				});
				envs.push({ frame, args, parent: callerEnv });
			}
		} else if (
			ts.isCallExpression(call) &&
			['case', 'hook'].includes(callKind(call, program) ?? '')
		) {
			envs.push({ frame: { kind: 'root', fn: frame.fn, call } });
		} else {
			envs.push({
				frame,
				unread: `\`${frame.name}\` is passed on as a value (${id.getSourceFile().fileName}:${line(id)})`
			});
		}
	}
	return envs;
};

const line = (n: ts.Node) => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;

/** A name's binding as seen from a node, in an env. */
const bindingOf = (id: ts.Identifier, env: Env, program: Program): Bound => {
	const name = id.text;
	const sf = id.getSourceFile();
	const declIn = (stmts: readonly ts.Statement[]): Bound | undefined => {
		for (const s of stmts) {
			if (ts.isVariableStatement(s))
				for (const d of s.declarationList.declarations) {
					if (ts.isIdentifier(d.name) && d.name.text === name) {
						if (!(s.declarationList.flags & ts.NodeFlags.Const))
							return { unread: `\`${name}\` is a let` };
						return d.initializer
							? { expr: d.initializer, env }
							: { unread: `\`${name}\` has no value` };
					}
					if (!ts.isIdentifier(d.name) && d.name.getText().match(new RegExp(`\\b${name}\\b`)))
						return { unread: `\`${name}\` is destructured` };
				}
			if (ts.isFunctionDeclaration(s) && s.name?.text === name)
				return { expr: s as unknown as ts.Expression, env };
		}
		return undefined;
	};
	for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
		if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isModuleBlock(n)) {
			const found = declIn(n.statements);
			if (found) return found;
		}
		if (
			(ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isForStatement(n)) &&
			n.initializer
		) {
			if (
				ts.isVariableDeclarationList(n.initializer) &&
				n.initializer.declarations.some((d) => d.name.getText().match(new RegExp(`\\b${name}\\b`)))
			)
				return { unread: `\`${name}\` is a loop's variable` };
		}
		if (isFn(n)) {
			for (const param of n.parameters) {
				const names = ts.isIdentifier(param.name)
					? [param.name.text]
					: ts.isObjectBindingPattern(param.name)
						? param.name.elements.map((el) => el.name.getText())
						: [param.name.getText()];
				if (!names.includes(name)) continue;
				const holder = [env, ...ancestors(env)].find(
					(e) => e.frame.kind !== 'module' && e.frame.fn === n
				);
				if (holder?.frame.kind === 'root') return { fixture: name };
				if (holder?.frame.kind === 'helper') {
					if (holder.unread) return { unread: holder.unread };
					return holder.args?.get(name) ?? { unread: `\`${name}\` is not given` };
				}
				return { unread: `\`${name}\` is a callback's parameter` };
			}
			if (ts.isFunctionExpression(n) && n.name?.text === name)
				return { unread: `\`${name}\` is recursive` };
		}
	}
	const from = program.imports.get(sf.fileName)?.get(name);
	if (from) {
		const target = program.files.get(from.file)!;
		const found = declIn(target.statements);
		if (found && 'expr' in found)
			return { expr: found.expr, env: { frame: { kind: 'module', sf: target } } };
		return found ?? { unread: `\`${name}\` is not a const of ${from.file}` };
	}
	return { unread: `\`${name}\` is not found` };
};

function ancestors(env: Env): Env[] {
	const out: Env[] = [];
	for (let e = env.parent; e; e = e.parent) out.push(e);
	return out;
}

// What `serviceWorkers` an options object or a `use` sets.
type Sw = 'block' | 'allow' | undefined | { unread: string };

const swOf = (expr: ts.Expression, env: Env, program: Program, depth = 0): Sw => {
	if (depth > MAX_DEPTH) return { unread: 'options nested past the walk’s depth' };
	const e = unwrap(expr);
	if (ts.isIdentifier(e)) {
		const b = bindingOf(e, env, program);
		return 'expr' in b
			? swOf(b.expr, b.env, program, depth + 1)
			: { unread: 'unread' in b ? b.unread : `fixture \`${e.text}\`` };
	}
	if (
		ts.isElementAccessExpression(e) &&
		ts.isIdentifier(e.expression) &&
		e.expression.text === 'devices'
	)
		return undefined;
	if (!ts.isObjectLiteralExpression(e)) return { unread: `options \`${squash(e.getText())}\`` };
	let sw: Sw;
	for (const p of e.properties) {
		if (ts.isSpreadAssignment(p)) {
			const inner = swOf(p.expression, env, program, depth + 1);
			if (inner !== undefined) sw = inner;
		} else if (p.name && ts.isIdentifier(p.name) && p.name.text === 'serviceWorkers') {
			const v = ts.isPropertyAssignment(p)
				? stringOf(p.initializer, env, program)
				: ts.isShorthandPropertyAssignment(p)
					? stringOf(p.name, env, program)
					: undefined;
			sw = v === 'block' || v === 'allow' ? v : { unread: `serviceWorkers: ${p.getText()}` };
		}
	}
	return sw;
};

const stringOf = (
	expr: ts.Expression,
	env: Env,
	program: Program,
	depth = 0
): string | undefined => {
	const e = unwrap(expr);
	if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
	if (ts.isIdentifier(e) && depth < MAX_DEPTH) {
		const b = bindingOf(e, env, program);
		return 'expr' in b ? stringOf(b.expr, b.env, program, depth + 1) : undefined;
	}
	return undefined;
};

/** The scopes around a case, innermost first: each describe's body and each helper body crossed. */
type Scope = { body: ts.Node; title?: string };

const chainsOf = (node: ts.Node, program: Program, depth = 0): Scope[][] => {
	const scopes: Scope[] = [];
	for (let n = node.parent; n; n = n.parent) {
		if (!isFn(n)) continue;
		const place = placeOf(n);
		if (place === 'here') continue;
		if (place) {
			if (callKind(place.call, program) === 'describe')
				scopes.push({ body: n.body!, title: titleOf(place.call, program) });
			continue;
		}
		// A helper holding cases (`footerCases()`): its `use` counts, and the
		// chain goes on at each place it is called; one whose calls the walk
		// cannot follow goes on where it is written.
		scopes.push({ body: n.body! });
		const frame = helperFrame(n);
		if (frame.untraced) continue;
		if (depth > MAX_DEPTH) return [scopes];
		return sitesOf(frame, program).flatMap((id) =>
			chainsOf(id, program, depth + 1).map((outer) => [...scopes, ...outer])
		);
	}
	return [scopes];
};

/** The `serviceWorkers` a chain gives a case, and where it is set. */
const chainSw = (
	chain: Scope[],
	sf: ts.SourceFile,
	program: Program
): { sw: Sw; where: string } => {
	const usesIn = (stmts: readonly ts.Statement[]) =>
		stmts
			.filter(ts.isExpressionStatement)
			.map((s) => s.expression)
			.filter(
				(e): e is ts.CallExpression => ts.isCallExpression(e) && callKind(e, program) === 'use'
			);
	const fileEnv: Env = { frame: { kind: 'module', sf } };
	const pick = (calls: ts.CallExpression[]) => {
		let sw: Sw;
		for (const c of calls) {
			const v = c.arguments[0] ? swOf(c.arguments[0], fileEnv, program) : undefined;
			if (v !== undefined) sw = v;
		}
		return sw;
	};
	for (const scope of chain) {
		const body = scope.body;
		if (!ts.isBlock(body)) continue;
		const sw = pick(usesIn(body.statements));
		if (sw !== undefined)
			return {
				sw,
				where: scope.title ? `the describe '${scope.title}'` : 'a helper holding the case'
			};
	}
	const home = chain.length ? chain[chain.length - 1].body.getSourceFile() : sf;
	const sw = pick(usesIn(home.statements));
	return { sw, where: sw === undefined ? 'no describe and not the file' : 'the file' };
};

// A stub's matcher.
type Matcher =
	| { kind: 'glob'; glob: string }
	| { kind: 'regex'; re: RegExp }
	| { kind: 'fn'; test: (u: URL) => unknown }
	/** A function read in part: `false` where a test it ands is false, `undefined` where none is. */
	| { kind: 'partial'; test: (u: URL) => false | undefined; why: string }
	| { kind: 'unread'; why: string };

const GLOBALS = new Set([
	'URL',
	'URLSearchParams',
	'Number',
	'String',
	'Boolean',
	'RegExp',
	'Math',
	'JSON',
	'Array',
	'Object',
	'Set',
	'Map',
	'parseInt',
	'parseFloat',
	'decodeURIComponent',
	'encodeURIComponent',
	'undefined',
	'Infinity',
	'NaN',
	'isNaN'
]);

/**
 * The value of a const a matcher reads, if the walk can make it: plain data,
 * a function that reads only such consts (`isPageRead`), or such a function's
 * call on them (`seriesAction('favourite')`).
 */
const constOf = (
	expr: ts.Expression,
	env: Env,
	program: Program,
	depth = 0
): { value: unknown } | undefined => {
	if (depth > MAX_DEPTH) return undefined;
	const e = unwrap(expr);
	if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return { value: e.text };
	if (ts.isNumericLiteral(e)) return { value: Number(e.text) };
	if (e.kind === ts.SyntaxKind.TrueKeyword) return { value: true };
	if (e.kind === ts.SyntaxKind.FalseKeyword) return { value: false };
	if (ts.isRegularExpressionLiteral(e)) return { value: regexOf(e.text) };
	if (ts.isTemplateExpression(e)) {
		let text = e.head.text;
		for (const span of e.templateSpans) {
			const part = constOf(span.expression, env, program, depth + 1);
			if (!part || !['string', 'number'].includes(typeof part.value)) return undefined;
			text += String(part.value) + span.literal.text;
		}
		return { value: text };
	}
	if (ts.isArrayLiteralExpression(e)) {
		const items = e.elements.map((x) => constOf(x, env, program, depth + 1));
		return items.every(Boolean) ? { value: items.map((x) => x!.value) } : undefined;
	}
	if (
		ts.isNewExpression(e) &&
		ts.isIdentifier(e.expression) &&
		e.expression.text === 'Set' &&
		e.arguments?.length === 1
	) {
		const items = constOf(e.arguments[0], env, program, depth + 1);
		return items && Array.isArray(items.value) ? { value: new Set(items.value) } : undefined;
	}
	if (ts.isIdentifier(e)) {
		const b = bindingOf(e, env, program);
		return 'expr' in b ? constOf(b.expr, b.env, program, depth + 1) : undefined;
	}
	if (ts.isArrowFunction(e) || ts.isFunctionExpression(e) || ts.isFunctionDeclaration(e))
		return compiled(e, env, program, depth + 1);
	if (ts.isCallExpression(e)) {
		const fn = constOf(e.expression, env, program, depth + 1);
		const args = e.arguments.map((a) => constOf(a, env, program, depth + 1));
		if (!fn || typeof fn.value !== 'function' || !args.every(Boolean)) return undefined;
		try {
			return { value: (fn.value as (...a: unknown[]) => unknown)(...args.map((a) => a!.value)) };
		} catch {
			return undefined;
		}
	}
	return undefined;
};

/** The tests a function's body ands: `a && b` is [a, b], a body that is one `return` its expression. */
const conjuncts = (fn: Fn): ts.Expression[] => {
	let body: ts.Node | undefined = fn.body;
	if (body && ts.isBlock(body))
		body =
			body.statements.length === 1 && ts.isReturnStatement(body.statements[0])
				? body.statements[0].expression
				: undefined;
	if (!body || !ts.isExpression(body as ts.Node)) return [];
	const split = (x: ts.Expression): ts.Expression[] => {
		x = ts.isParenthesizedExpression(x) ? x.expression : x;
		return ts.isBinaryExpression(x) &&
			x.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
			? [...split(x.left), ...split(x.right)]
			: [x];
	};
	return split(body as ts.Expression);
};

/**
 * A function the walk can run: every name it reads but declares is a const
 * `constOf` makes. With [part], only that test of its body, on its parameters.
 */
const compiled = (
	fn: Fn,
	env: Env,
	program: Program,
	depth: number,
	part?: ts.Expression
): { value: unknown } | undefined => {
	if (ts.isMethodDeclaration(fn)) return undefined;
	const scope: Record<string, unknown> = { URL, URLSearchParams };
	const names = freeNames(fn).filter((id) => !part || (id.pos >= part.pos && id.end <= part.end));
	for (const id of names) {
		if (id.text in scope) continue;
		const b = bindingOf(id, env, program);
		const value = 'expr' in b ? constOf(b.expr, b.env, program, depth + 1) : undefined;
		if (!value) return undefined;
		scope[id.text] = value.value;
	}
	const source = part
		? `(${fn.parameters.map((p) => p.getText()).join(', ')}) => (${part.getText()})`
		: ts.isFunctionDeclaration(fn)
			? fn.getText().replace(/^(export\s+)?(async\s+)?function\s+\w+/, '$2function')
			: fn.getText();
	const js = ts.transpileModule(`(${source})`, {
		compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
	}).outputText;
	return { value: runInNewContext(js, scope) };
};

/** The names a function reads that it does not declare. */
const freeNames = (fn: Fn): ts.Identifier[] => {
	const declared = new Set<string>();
	const declare = (name: ts.BindingName) => {
		if (ts.isIdentifier(name)) declared.add(name.text);
		else for (const el of name.elements) if (!ts.isOmittedExpression(el)) declare(el.name);
	};
	const collect = (n: ts.Node) => {
		if (isFn(n)) n.parameters.forEach((p) => declare(p.name));
		if (ts.isVariableDeclaration(n)) declare(n.name);
		ts.forEachChild(n, collect);
	};
	collect(fn);
	const free: ts.Identifier[] = [];
	const visit = (n: ts.Node) => {
		if (ts.isTypeNode(n)) return;
		if (
			ts.isIdentifier(n) &&
			!declared.has(n.text) &&
			!GLOBALS.has(n.text) &&
			!(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
			!(ts.isPropertyAssignment(n.parent) && n.parent.name === n) &&
			!(ts.isParameter(n.parent) && n.parent.name === n) &&
			!(ts.isVariableDeclaration(n.parent) && n.parent.name === n) &&
			!(ts.isBindingElement(n.parent) && (n.parent.name === n || n.parent.propertyName === n)) &&
			!(isFn(n.parent) && n.parent.name === n)
		)
			free.push(n);
		ts.forEachChild(n, visit);
	};
	ts.forEachChild(fn, visit);
	return free;
};

/** The matcher a value the walk made stands for. */
const matcherOfValue = (value: unknown): Matcher | undefined =>
	typeof value === 'string'
		? { kind: 'glob', glob: widenOrigin(value) }
		: value instanceof RegExp || Object.prototype.toString.call(value) === '[object RegExp]'
			? { kind: 'regex', re: new RegExp((value as RegExp).source, (value as RegExp).flags) }
			: typeof value === 'function'
				? { kind: 'fn', test: value as (u: URL) => unknown }
				: undefined;

const matcherOf = (expr: ts.Expression, env: Env, program: Program, depth = 0): Matcher => {
	if (depth > MAX_DEPTH) return { kind: 'unread', why: 'consts nested past the walk’s depth' };
	const e = unwrap(expr);
	// Whatever the walk can make whole: a literal, a template of consts, a
	// const, a function of consts, or a call of one.
	const made = constOf(e, env, program);
	const whole = made && matcherOfValue(made.value);
	if (whole) return whole;
	// A substitution the walk cannot read (`${base}`, `${id}`) stands for
	// anything: over-flagging costs an allow-list line, under-flagging is the bug.
	if (ts.isTemplateExpression(e)) {
		const part = (x: ts.Expression) => {
			const v = constOf(x, env, program);
			return v && ['string', 'number'].includes(typeof v.value) ? String(v.value) : '**';
		};
		return {
			kind: 'glob',
			glob: widenOrigin(
				[e.head.text, ...e.templateSpans.map((s) => `${part(s.expression)}${s.literal.text}`)].join(
					''
				)
			)
		};
	}
	if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
		const part = (x: ts.Expression) => {
			const v = constOf(x, env, program);
			return v && typeof v.value === 'string' ? v.value : '**';
		};
		return { kind: 'glob', glob: widenOrigin(part(e.left) + part(e.right)) };
	}
	if (
		ts.isNewExpression(e) &&
		ts.isIdentifier(e.expression) &&
		e.expression.text === 'RegExp' &&
		e.arguments?.length
	) {
		const [pattern, flags] = e.arguments.map(unwrap);
		const source =
			ts.isStringLiteral(pattern) || ts.isNoSubstitutionTemplateLiteral(pattern)
				? pattern.text
				: ts.isTemplateExpression(pattern)
					? [pattern.head.text, ...pattern.templateSpans.map((s) => `.*${s.literal.text}`)].join('')
					: undefined;
		if (source === undefined) return { kind: 'unread', why: `\`${squash(e.getText())}\`` };
		return {
			kind: 'regex',
			re: new RegExp(source, flags && ts.isStringLiteral(flags) ? flags.text : '')
		};
	}
	if (ts.isIdentifier(e)) {
		const b = bindingOf(e, env, program);
		if ('expr' in b) return matcherOf(b.expr, b.env, program, depth + 1);
		return { kind: 'unread', why: 'unread' in b ? b.unread : `fixture \`${e.text}\`` };
	}
	if (ts.isArrowFunction(e) || ts.isFunctionExpression(e) || ts.isFunctionDeclaration(e)) {
		const unread = (within: ts.Node) =>
			freeNames(e).find((id) => {
				if (id.pos < within.pos || id.end > within.end) return false;
				const b = bindingOf(id, env, program);
				return !('expr' in b) || !constOf(b.expr, b.env, program);
			});
		const why = `the function reads \`${unread(e)?.text ?? '?'}\`, which the walk cannot make`;
		// `(u) => isPageRead(u) && u.searchParams.get('offset') === String(SIZE)`:
		// each test it ands that reads only consts still rules a URL out.
		const tests = conjuncts(e).flatMap((c) => {
			if (unread(c)) return [];
			const made = compiled(e, env, program, depth + 1, c);
			return made && typeof made.value === 'function' ? [made.value as (u: URL) => unknown] : [];
		});
		if (!tests.length) return { kind: 'unread', why };
		return { kind: 'partial', test: (u) => (tests.some((t) => !t(u)) ? false : undefined), why };
	}
	return { kind: 'unread', why: `\`${squash(e.getText()).slice(0, 80)}\`` };
};

/** A glob naming a loopback origin stands for any origin: the samples are on another port. */
const widenOrigin = (glob: string) =>
	glob.replace(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(?=\/)/, '**');

/** The worker's entries a matcher reaches, by their samples. */
const reached = (m: Matcher, paths: WorkerPath[]): WorkerPath[] | { unread: string } => {
	if (m.kind === 'unread') return { unread: m.why };
	const hits = (url: string) => {
		if (m.kind === 'glob') return urlMatches(m.glob, url);
		if (m.kind === 'regex') return urlMatches(m.re, url);
		if (m.kind === 'partial') {
			if (m.test(new URL(url)) === undefined) throw new Error(m.why);
			return false;
		}
		return !!m.test(new URL(url));
	};
	try {
		return paths.filter((p) => p.samples.some(hits));
	} catch (err) {
		return {
			unread:
				m.kind === 'partial' ? m.why : `the matcher throws on a sample: ${(err as Error).message}`
		};
	}
};

// A stub's page or context.
type Ctx =
	| { kind: 'fixture' }
	| { kind: 'own'; options?: ts.Expression; env: Env }
	| { kind: 'unread'; why: string };

const browserish = (expr: ts.Expression, env: Env, program: Program, depth = 0): boolean => {
	const e = unwrap(expr);
	if (depth > MAX_DEPTH) return false;
	if (ts.isIdentifier(e)) {
		if (
			['chromium', 'firefox', 'webkit'].includes(e.text) &&
			program.imports.get(e.getSourceFile().fileName)?.get(e.text) === undefined
		) {
			const b = bindingOf(e, env, program);
			if (!('expr' in b)) return true;
		}
		const b = bindingOf(e, env, program);
		if ('fixture' in b) return b.fixture === 'browser';
		return 'expr' in b && browserish(b.expr, b.env, program, depth + 1);
	}
	if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression))
		return e.expression.name.text === 'launch';
	return (
		ts.isPropertyAccessExpression(e) && ['chromium', 'firefox', 'webkit'].includes(e.name.text)
	);
};

const contextOf = (expr: ts.Expression, env: Env, program: Program, depth = 0): Ctx => {
	if (depth > MAX_DEPTH) return { kind: 'unread', why: 'a page nested past the walk’s depth' };
	const e = unwrap(expr);
	if (ts.isIdentifier(e)) {
		const b = bindingOf(e, env, program);
		if ('fixture' in b)
			return b.fixture === 'page' || b.fixture === 'context'
				? { kind: 'fixture' }
				: { kind: 'unread', why: `the fixture \`${b.fixture}\`` };
		if ('unread' in b) return { kind: 'unread', why: b.unread };
		return contextOf(b.expr, b.env, program, depth + 1);
	}
	if (ts.isCallExpression(e)) {
		const callee = e.expression;
		if (ts.isPropertyAccessExpression(callee)) {
			const method = callee.name.text;
			const target = callee.expression;
			if (method === 'newContext') return { kind: 'own', options: e.arguments[0], env };
			if (method === 'launchPersistentContext')
				return { kind: 'own', options: e.arguments[1], env };
			if (method === 'newPage')
				return browserish(target, env, program)
					? { kind: 'own', options: e.arguments[0], env }
					: contextOf(target, env, program, depth + 1);
			if (method === 'context' || method === 'waitForEvent' || method === 'pages')
				return contextOf(target, env, program, depth + 1);
		}
		if (ts.isIdentifier(callee) && callee.text === 'waitsForHydration' && e.arguments[0])
			return contextOf(e.arguments[0], env, program, depth + 1);
	}
	if (ts.isElementAccessExpression(e)) return contextOf(e.expression, env, program, depth + 1);
	return { kind: 'unread', why: `the page \`${squash(e.getText()).slice(0, 80)}\`` };
};

type Finding = {
	file: string;
	line: number;
	titles: string;
	matcher: string;
	reaches: string;
	why: string;
};

const say = (f: Finding) =>
	`${f.file}:${f.line} › ${f.titles} › route(${f.matcher}) reaches ${f.reaches}: ${f.why}`;

const rootOf = (env: Env): Env => {
	let e = env;
	while (e.parent) e = e.parent;
	return e;
};

/** Every stub on a worker path (or one it cannot read) that runs without the worker blocked. */
const unblockedStubs = (files: Files, paths: WorkerPath[] = WORKER_PATHS) => {
	const program = programOf(files);
	const findings = new Map<string, Finding>();
	let stubs = 0;
	for (const sf of program.files.values()) {
		const visit = (n: ts.Node) => {
			if (
				ts.isCallExpression(n) &&
				ts.isPropertyAccessExpression(n.expression) &&
				n.expression.name.text === 'route' &&
				n.arguments.length >= 1
			) {
				stubs++;
				judge(n);
			}
			ts.forEachChild(n, visit);
		};
		const judge = (call: ts.CallExpression) => {
			const receiver = (call.expression as ts.PropertyAccessExpression).expression;
			const matcherText = squash(call.arguments[0].getText());
			for (const env of envsOf(frameOf(call, program), program)) {
				const root = rootOf(env);
				// A function whose calls the walk cannot follow (an object's method,
				// one passed on as a value): no case is known to run it, so it is
				// read where it is written, and the block around it decides.
				const untraced = root.frame.kind === 'helper' ? root.unread : undefined;
				const m = matcherOf(call.arguments[0], env, program);
				const hit = reached(m, paths);
				if (Array.isArray(hit) && hit.length === 0) continue;
				const reaches = Array.isArray(hit)
					? hit.map((p) => p.doc).join(', ')
					: `a matcher it cannot read (${hit.unread})`;
				const read = contextOf(receiver, env, program);
				const ctx: Ctx = untraced && read.kind === 'unread' ? { kind: 'fixture' } : read;
				const chains =
					root.frame.kind === 'root'
						? chainsOf(root.frame.call, program).map((chain) => ({
								chain,
								call: root.frame.kind === 'root' ? root.frame.call : undefined
							}))
						: untraced
							? chainsOf(call, program).map((chain) => ({
									chain,
									call: lexicalRoot(call, program)
								}))
							: [{ chain: [] as Scope[], call: undefined }];
				for (const { chain, call: rootCall } of chains) {
					// A stub in a helper module is named with the file of each case
					// that runs it: two files can hold cases of one title.
					const caseFile = (
						chain.length
							? chain[chain.length - 1].body.getSourceFile()
							: (rootCall?.getSourceFile() ?? sf)
					).fileName;
					const titles = [
						...(caseFile === sf.fileName ? [] : [caseFile]),
						...chain
							.filter((s) => s.title)
							.map((s) => s.title!)
							.reverse(),
						...(rootCall ? [titleOf(rootCall, program)] : [])
					].join(' › ');
					const block = chainSw(chain, rootCall?.getSourceFile() ?? sf, program);
					let why: string | undefined;
					if (ctx.kind === 'unread') why = `cannot tell which context it is on (${ctx.why})`;
					else {
						const own =
							ctx.kind === 'own' && ctx.options ? swOf(ctx.options, ctx.env, program) : undefined;
						const sw = own !== undefined ? own : block.sw;
						const where = own !== undefined ? 'its own newContext' : block.where;
						if (typeof sw === 'object')
							why = `cannot read the serviceWorkers ${where} sets (${sw.unread})`;
						else if (sw === undefined) why = `nothing sets serviceWorkers (${where})`;
						else if (sw === 'allow') why = `serviceWorkers is 'allow' in ${where}`;
					}
					if (!why) continue;
					if (untraced) why = `${why}, and its calls are not followed: ${untraced}`;
					const finding = {
						file: sf.fileName,
						line: line(call),
						titles,
						matcher: matcherText,
						reaches,
						why
					};
					findings.set(say(finding), finding);
				}
			}
		};
		visit(sf);
	}
	return { findings: [...findings.values()], stubs, files: program.files.size };
};

// ---------------------------------------------------------------------------
// The stubs that run unblocked on purpose, each with its reason. Keyed by
// file, titles and the matcher as written, never by line: a stale entry fails.

type Allowed = { file: string; titles: string; matcher: string; why: string };

const ALLOWED: Allowed[] = [
	{
		file: 'tests/band-dismiss-flow.e2e.ts',
		titles: '✕ while UNDO is mid-flight: the band goes, and UNDO still answers',
		matcher: "'**/*'",
		why: 'it holds back only the POST `undoMove`, and continues every other request: the worker answers no POST (`src/service-worker.ts`, its `fetch` handler returns at once for one), so it never comes between this stub and what the stub is for'
	}
];

const allows = (a: Allowed, f: Finding) =>
	a.file === f.file && a.titles === f.titles && a.matcher === f.matcher;

// ---------------------------------------------------------------------------

const e2eFiles = (): Files => {
	const files: Files = new Map();
	const add = (file: string) => {
		if (files.has(file) || !existsSync(file)) return;
		const source = readFileSync(file, 'utf8');
		files.set(file, source);
		const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false);
		for (const stmt of sf.statements)
			if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
				const spec = stmt.moduleSpecifier.text;
				if (!spec.startsWith('.')) continue;
				const base = posix.normalize(posix.join(posix.dirname(file), spec));
				const found = [base, `${base}.ts`, `${base}/index.ts`].find(
					(p) => p.endsWith('.ts') && p.startsWith('tests/') && existsSync(p)
				);
				if (found) add(found);
			}
	};
	for (const name of readdirSync('tests')
		.filter((n) => n.endsWith('.e2e.ts'))
		.sort())
		add(`tests/${name}`);
	return files;
};

describe('the worker’s paths', () => {
	const tests = handlerTests(readFileSync(WORKER, 'utf8'));
	const statics = new Set(staticFiles());
	const testOf = (p: WorkerPath) => tests.find((t) => t.text === p.test)!;
	const answers = (url: string) => {
		const u = new URL(url);
		return (
			u.origin === SAMPLE_ORIGIN &&
			WORKER_PATHS.some((p) => runTest(testOf(p).node, u.pathname, statics))
		);
	};

	it('are every test the handler answers on, and nothing else', () => {
		expect(tests.length).toBeGreaterThan(5);
		expect(WORKER_PATHS.map((p) => p.test).sort()).toEqual(tests.map((t) => t.text).sort());
	});

	it.each(WORKER_PATHS.filter((p) => p.samples.length))('$test answers its own samples', (p) => {
		for (const url of p.samples) {
			const u = new URL(url);
			expect(u.origin).toBe(SAMPLE_ORIGIN);
			expect(runTest(testOf(p).node, u.pathname, statics), url).toBe(true);
		}
	});

	it('sample every static file but the dictionary, and every folder a build writes under `/_app/immutable/`', () => {
		const assets = WORKER_PATHS.find((p) => p.test === 'ASSETS.has(path)')!;
		expect(assets.samples.map((u) => new URL(u).pathname).sort()).toEqual(
			[...statics].filter((f) => !f.startsWith('/dict/')).sort()
		);
		expect(assets.samples).toContain(`${SAMPLE_ORIGIN}/icons/icon-512.png`);
		const immutable = WORKER_PATHS.find((p) => p.test === 'path.startsWith(IMMUTABLE)')!;
		const folders = new Set(
			immutable.samples.map((u) => new URL(u).pathname.slice(IMMUTABLE_PREFIX.length).split('/')[0])
		);
		expect([...folders].sort()).toEqual(['assets', 'chunks', 'entry', 'nodes']);
		for (const entry of ['app.', 'start.'])
			expect(
				immutable.samples.some((u) => u.includes(`/entry/${entry}`)),
				entry
			).toBe(true);
	});

	// Only where a build is at hand: a folder a later SvelteKit writes, and no
	// sample stands for, shows up here.
	it.skipIf(!existsSync(BUILT))('sample each folder of the build at hand', () => {
		const immutable = WORKER_PATHS.find((p) => p.test === 'path.startsWith(IMMUTABLE)')!;
		const sampled = new Set(
			immutable.samples.map((u) => new URL(u).pathname.slice(IMMUTABLE_PREFIX.length).split('/')[0])
		);
		expect(readdirSync(BUILT).filter((f) => !sampled.has(f))).toEqual([]);
	});

	it('has samples for every test a URL can show', () => {
		expect(WORKER_PATHS.filter((p) => !p.samples.length).map((p) => p.test)).toEqual([
			"req.mode === 'navigate'"
		]);
	});

	it('leave what the worker sends to the network alone', () => {
		expect(NETWORK_SAMPLES.filter(answers)).toEqual([]);
		expect(statics.has('/manifest.webmanifest')).toBe(true);
	});

	it('are what doc/TESTING.md says the worker answers', () => {
		const doc = readFileSync('doc/TESTING.md', 'utf8');
		const start = doc.indexOf('**What the self-hosted worker answers**');
		const bullet = doc.slice(start, doc.indexOf('\n  - **', start + 1));
		expect(start).toBeGreaterThan(-1);
		expect(squash(bullet)).toContain('`tests/helpers/worker-paths.ts`');
		expect(WORKER_PATHS.filter((p) => !squash(bullet).includes(p.doc)).map((p) => p.doc)).toEqual(
			[]
		);
	});
});

describe('a stub on a worker path', () => {
	const files = e2eFiles();
	const { findings, stubs } = unblockedStubs(files);

	it('is read in every e2e file and the helpers they import', () => {
		const e2e = [...files.keys()].filter((f) => f.endsWith('.e2e.ts'));
		expect(e2e.length).toBe(readdirSync('tests').filter((n) => n.endsWith('.e2e.ts')).length);
		expect(e2e.length).toBeGreaterThan(200);
		expect([...files.keys()]).toContain('tests/helpers/strip-reshape.ts');
		expect(stubs).toBeGreaterThan(300);
	});

	it('runs with the worker blocked, but for the allowed', () => {
		// Joined into one string, so the failure prints each stub whole.
		expect(
			findings
				.filter((f) => !ALLOWED.some((a) => allows(a, f)))
				.map(say)
				.join('\n'),
			'block the worker around each (doc/TESTING.md, "Block the narrowest scope"), or allow it in ALLOWED with its reason'
		).toBe('');
	});

	it.each(ALLOWED.map((a) => [`${a.file} › ${a.titles} › ${a.matcher}`, a] as const))(
		'allowed: %s still runs unblocked',
		(_, a) => {
			expect(
				findings.some((f) => allows(a, f)),
				'this entry matches no unblocked stub: take it off ALLOWED'
			).toBe(true);
		}
	);
});

/** Made-up files, one shape each, so a shape the real tree stops using stays covered. */
describe('the walk', () => {
	const head = "import { expect, test } from './fixtures';\n";
	const run = (sources: Record<string, string>) =>
		unblockedStubs(new Map(Object.entries(sources))).findings.map(
			(f) => `${f.file}:${f.line} ${f.titles} ${f.matcher} :: ${f.why}`
		);
	const one = (body: string) => run({ 'tests/a.e2e.ts': head + body });

	describe('a matcher', () => {
		it.each([
			["'**/api/entries/*/pages/*'"],
			["'**/api/series/*/epub?*'"],
			["'**/_app/immutable/nodes/0.*.js'"],
			["'**/_app/immutable/chunks/*.js'"],
			["'**/_app/immutable/entry/app.*.js'"],
			["'**/icons/icon-512.png'"],
			["'**/__data.json*'"],
			['/\\/read\\/\\d+/'],
			["new RegExp('/api/anime/file/\\\\d+$')"],
			['`${baseURL}/api/entries/*/pages/*`'],
			['`${HERE}/api/entries/*/pages/*`'],
			["'http://localhost:4383/api/anime/episode/*/videos'"],
			["(u) => u.pathname === '/__data.json'"],
			['(u: URL) => /\\/series\\/\\d+\\/__data\\.json$/.test(u.pathname)']
		])('%s reaches the worker', (matcher) => {
			expect(
				one(
					`const HERE = 'http://localhost:4173';\ntest('t', async ({ page }) => {\n\tawait page.route(${matcher}, (r) => r.continue());\n});\n`
				)
			).toHaveLength(1);
		});

		it.each([
			["'**/_app/version.json'"],
			["'**/api/library'"],
			["'**/api/command*'"],
			["'https://graphql.anilist.co/**'"],
			['/\\/links\\/season/'],
			["(u) => u.pathname === '/api/library'"],
			['`${ELSEWHERE}/**`'],
			['isLibrary'],
			["(u) => isLibrary(u) && u.searchParams.get('limit') === String(size)"],
			["seriesAction('favourite')"]
		])('%s does not', (matcher) => {
			expect(
				one(
					`const ELSEWHERE = 'http://192.168.1.23:42143';\nconst isLibrary = (u: URL) => u.pathname === '/api/library';\nconst seriesAction = (action: string) => (u: URL) => /^\\/series\\/\\d+$/.test(u.pathname) && u.search === \`?/\${action}\`;\ntest('t', async ({ page }) => {\n\tconst size = await page.evaluate(() => 3);\n\tawait page.route(${matcher}, (r) => r.continue());\n});\n`
				)
			).toEqual([]);
		});

		it('is a function read in part, unread where no test it ands rules the URL out', () => {
			const found = one(
				`function isData(u: URL) {\n\treturn u.pathname.endsWith('/__data.json');\n}\ntest('t', async ({ page }) => {\n\tconst size = await page.evaluate(() => 3);\n\tawait page.route((u) => isData(u) && u.search === String(size), (r) => r.continue());\n\tawait page.route((u) => u.search === String(size), (r) => r.continue());\n});\n`
			);
			expect(found).toEqual([
				'tests/a.e2e.ts:7 t (u) => isData(u) && u.search === String(size) :: nothing sets serviceWorkers (no describe and not the file)',
				'tests/a.e2e.ts:8 t (u) => u.search === String(size) :: nothing sets serviceWorkers (no describe and not the file)'
			]);
		});

		it('is read through a const, and an imported one', () => {
			expect(
				run({
					'tests/a.e2e.ts': `${head}import { PAGES } from './helpers/paths';\nconst DATA = (u: URL) => u.pathname.endsWith('/__data.json');\ntest('t', async ({ page }) => {\n\tawait page.route(PAGES, (r) => r.continue());\n\tawait page.route(DATA, (r) => r.continue());\n});\n`,
					'tests/helpers/paths.ts': "export const PAGES = '**/api/entries/*/pages/*';\n"
				})
			).toHaveLength(2);
		});

		it('is a function evaluated with the consts it closes over, and unread past them', () => {
			const found = one(
				`const AT = '/__data.json';\nconst OFF = ['/api/library'];\ntest('t', async ({ page }) => {\n\tconst mine = '/api/entries/1/pages/0';\n\tawait page.route((u) => u.pathname === AT, (r) => r.continue());\n\tawait page.route((u) => OFF.includes(u.pathname), (r) => r.continue());\n\tawait page.route((u) => u.pathname === mine, (r) => r.continue());\n\tlet later = 'x';\n\tawait page.route((u) => u.pathname === later, (r) => r.continue());\n});\n`
			);
			expect(found.map((f) => f.split(' :: ')[0])).toEqual([
				'tests/a.e2e.ts:6 t (u) => u.pathname === AT',
				'tests/a.e2e.ts:8 t (u) => u.pathname === mine',
				'tests/a.e2e.ts:10 t (u) => u.pathname === later'
			]);
		});

		it('pins the glob rules it takes from Playwright', () => {
			// `*` stops at `/`, `**` does not, `?` is a literal `?`, `{a,b}` alternates.
			expect(urlMatches('**/api/*/epub', `${SAMPLE_ORIGIN}/api/series/epub`)).toBe(true);
			expect(urlMatches('**/api/*/epub', `${SAMPLE_ORIGIN}/api/series/1/epub`)).toBe(false);
			expect(urlMatches('**/api/**/epub', `${SAMPLE_ORIGIN}/api/series/1/epub`)).toBe(true);
			expect(urlMatches('**/epub?*', `${SAMPLE_ORIGIN}/api/series/1/epub?v=1`)).toBe(true);
			expect(urlMatches('**/epub?*', `${SAMPLE_ORIGIN}/api/series/1/epubs`)).toBe(false);
			expect(urlMatches('**/{pages,text}', `${SAMPLE_ORIGIN}/api/entries/1/text`)).toBe(true);
			expect(urlMatches('**/{pages,text}', `${SAMPLE_ORIGIN}/api/entries/1/epub`)).toBe(false);
			expect(urlMatches('/api/library', `${SAMPLE_ORIGIN}/api/library`)).toBe(true);
		});
	});

	describe('a block', () => {
		const stub = "\t\tawait page.route('**/api/entries/*/pages/*', (r) => r.continue());\n";

		it('is a describe’s use, a nested one, or the file’s, wherever it sits', () => {
			expect(
				one(
					`test.describe('d', () => {\n\ttest.use({ serviceWorkers: 'block' });\n\ttest.describe('e', () => {\n\t\ttest('t', async ({ page }) => {\n${stub}\t\t});\n\t});\n});\n`
				)
			).toEqual([]);
			expect(
				one(
					`async function helper() {}\ntest('t', async ({ page }) => {\n${stub}});\ntest.use({ serviceWorkers: 'block' });\n`
				)
			).toEqual([]);
			expect(
				one(
					`test.describe.serial('d', () => {\n\ttest('t', async ({ page }) => {\n${stub}\t});\n});\n`
				)
			).toEqual([
				"tests/a.e2e.ts:4 d › t '**/api/entries/*/pages/*' :: nothing sets serviceWorkers (no describe and not the file)"
			]);
		});

		it('is read through a const, `as const`, and a spread from an import', () => {
			expect(
				run({
					'tests/a.e2e.ts': `${head}const DESKTOP = { viewport: { width: 1, height: 1 }, serviceWorkers: 'block' as const };\ntest.describe('d', () => {\n\ttest.use(DESKTOP);\n\ttest('t', async ({ page }) => {\n${stub}\t});\n});\n`,
					'tests/b.e2e.ts': `${head}import { shared } from './helpers/use';\ntest.use({ ...shared, viewport: { width: 1, height: 1 } });\ntest('t', async ({ page }) => {\n${stub}});\n`,
					'tests/helpers/use.ts': "export const shared = { serviceWorkers: 'block' as const };\n"
				})
			).toEqual([]);
		});

		it('is taken away by an inner allow, and by a spread’s later allow', () => {
			expect(
				one(
					`test.use({ serviceWorkers: 'block' });\ntest.describe('online', () => {\n\ttest.use({ serviceWorkers: 'allow' });\n\ttest('t', async ({ page }) => {\n${stub}\t});\n});\ntest('blocked', async ({ page }) => {\n${stub}});\n`
				)
			).toEqual([
				"tests/a.e2e.ts:6 online › t '**/api/entries/*/pages/*' :: serviceWorkers is 'allow' in the describe 'online'"
			]);
		});

		it('takes a plain describe of @playwright/test’s own test', () => {
			expect(
				run({
					'tests/a.e2e.ts': `import { test as plain } from '@playwright/test';\nplain.describe('d', () => {\n\tplain.use({ serviceWorkers: 'block' });\n\tplain('t', async ({ page }) => {\n${stub}\t});\n});\nplain('open', async ({ page }) => {\n${stub}});\n`
				})
			).toEqual([
				"tests/a.e2e.ts:9 open '**/api/entries/*/pages/*' :: nothing sets serviceWorkers (no describe and not the file)"
			]);
		});
	});

	describe('a context of its own', () => {
		const body = (describeUse: string, options: string) =>
			`test.describe('d', () => {\n\t${describeUse}\n\ttest('t', async ({ browser }) => {\n\t\tconst context = await browser.newContext(${options});\n\t\tconst page = await context.newPage();\n\t\tawait page.route('**/__data.json', (r) => r.continue());\n\t});\n});\n`;

		it('is blocked by its own option, or else by the case’s use', () => {
			expect(one(body('', "{ serviceWorkers: 'block' }"))).toEqual([]);
			expect(one(body("test.use({ serviceWorkers: 'block' });", ''))).toEqual([]);
			expect(one(body("test.use({ serviceWorkers: 'block' });", '{ locale: "en" }'))).toEqual([]);
		});

		it('is not, with neither or with its own allow', () => {
			expect(one(body('', ''))).toHaveLength(1);
			expect(
				one(body("test.use({ serviceWorkers: 'block' });", "{ serviceWorkers: 'allow' }"))
			).toEqual([
				"tests/a.e2e.ts:7 d › t '**/__data.json' :: serviceWorkers is 'allow' in its own newContext"
			]);
		});

		it('is followed from a browser launched by hand, through its page', () => {
			expect(
				one(
					`test('t', async ({ playwright }) => {\n\tconst firefox = await playwright.firefox.launch();\n\tconst context = await firefox.newContext({ serviceWorkers: 'block' });\n\tconst page = await context.newPage();\n\tawait page.route('**/__data.json', (r) => r.continue());\n\tconst other = await firefox.newPage();\n\tawait other.route('**/__data.json', (r) => r.continue());\n});\n`
				)
			).toEqual([
				"tests/a.e2e.ts:8 t '**/__data.json' :: nothing sets serviceWorkers (no describe and not the file)"
			]);
		});
	});

	describe('a helper', () => {
		it('is judged at every call, with the matcher its caller gives', () => {
			expect(
				one(
					`async function missing(page, glob: string) {\n\tawait page.route(glob, (r) => r.continue());\n}\ntest.describe('blocked', () => {\n\ttest.use({ serviceWorkers: 'block' });\n\ttest('t', async ({ page }) => missing(page, '**/__data.json'));\n});\ntest('open', async ({ page }) => missing(page, '**/__data.json'));\ntest('elsewhere', async ({ page }) => missing(page, '**/api/library'));\n`
				)
			).toEqual([
				'tests/a.e2e.ts:3 open glob :: nothing sets serviceWorkers (no describe and not the file)'
			]);
		});

		it('is followed into another module, and through helpers that call it, named by each case’s file', () => {
			expect(
				run({
					'tests/helpers/steps.ts':
						"async function pages(page) {\n\tawait page.route('**/api/entries/*/pages/*', (r) => r.continue());\n}\nexport async function steps(page) {\n\tawait pages(page);\n}\n",
					'tests/a.e2e.ts': `${head}import { steps } from './helpers/steps';\ntest.use({ serviceWorkers: 'block' });\ntest('t', ({ page }) => steps(page));\n`,
					'tests/b.e2e.ts': `${head}import { steps as walk } from './helpers/steps';\ntest('t', ({ page }) => walk(page));\n`,
					'tests/c.e2e.ts': `${head}import { steps } from './helpers/steps';\ntest('t', ({ page }) => steps(page));\n`
				})
			).toEqual([
				"tests/helpers/steps.ts:2 tests/b.e2e.ts › t '**/api/entries/*/pages/*' :: nothing sets serviceWorkers (no describe and not the file)",
				"tests/helpers/steps.ts:2 tests/c.e2e.ts › t '**/api/entries/*/pages/*' :: nothing sets serviceWorkers (no describe and not the file)"
			]);
		});

		it('that holds cases is judged in each describe it is called in', () => {
			expect(
				one(
					`function cases() {\n\ttest('t', async ({ page }) => {\n\t\tawait page.route('**/__data.json', (r) => r.continue());\n\t});\n}\ntest.describe('blocked', () => {\n\ttest.use({ serviceWorkers: 'block' });\n\tcases();\n});\ntest.describe('open', () => {\n\tcases();\n});\n`
				)
			).toEqual([
				"tests/a.e2e.ts:4 open › t '**/__data.json' :: nothing sets serviceWorkers (no describe and not the file)"
			]);
		});

		it('is climbed through a `new Promise` executor, as a callback inside the case is', () => {
			const held = `test('t', async ({ page }) => {\n\tawait new Promise<void>((arrived) => {\n\t\tvoid page.route('**/api/entries/*/pages/*', (r) => {\n\t\t\tarrived();\n\t\t\treturn r.continue();\n\t\t});\n\t});\n});\n`;
			expect(one(held)).toEqual([
				"tests/a.e2e.ts:4 t '**/api/entries/*/pages/*' :: nothing sets serviceWorkers (no describe and not the file)"
			]);
			expect(
				one(
					`test.describe('blocked', () => {\n\ttest.use({ serviceWorkers: 'block' });\n${held}});\n`
				)
			).toEqual([]);
		});

		it('is climbed through a function invoked on the spot', () => {
			expect(
				one(
					"test('t', async ({ page }) => {\n\tconst held = (async () => {\n\t\tawait page.route('**/__data.json', (r) => r.continue());\n\t})();\n\tawait held;\n});\n"
				)
			).toEqual([
				"tests/a.e2e.ts:4 t '**/__data.json' :: nothing sets serviceWorkers (no describe and not the file)"
			]);
		});

		it('whose calls cannot be followed is judged by the block around it, and says why', () => {
			const method =
				"const stubs = {\n\tasync pages(page) {\n\t\tawait page.route('**/api/entries/*/pages/*', (r) => r.continue());\n\t}\n};\n";
			const stored =
				"const stubs = {\n\tpages: async (page) => {\n\t\tawait page.route('**/api/entries/*/pages/*', (r) => r.continue());\n\t}\n};\n";
			const calls = "test('t', async ({ page }) => stubs.pages(page));\n";
			expect(one(method + calls)).toEqual([
				"tests/a.e2e.ts:4  '**/api/entries/*/pages/*' :: nothing sets serviceWorkers (no describe and not the file), and its calls are not followed: `pages` is an object’s method"
			]);
			expect(one(stored + calls)).toEqual([
				"tests/a.e2e.ts:4  '**/api/entries/*/pages/*' :: nothing sets serviceWorkers (no describe and not the file), and its calls are not followed: `pages` is a function stored in a property"
			]);
			expect(one(`test.use({ serviceWorkers: 'block' });\n${method}${calls}`)).toEqual([]);
			// Written inside a case, it is named by that case, and its describe's block counts.
			const inside = `test('t', async ({ page }) => {\n\t${method.replaceAll('\n', '\n\t')}await stubs.pages(page);\n});\n`;
			expect(one(inside)).toEqual([
				"tests/a.e2e.ts:5 t '**/api/entries/*/pages/*' :: nothing sets serviceWorkers (no describe and not the file), and its calls are not followed: `pages` is an object’s method"
			]);
			expect(
				one(
					`test.describe('blocked', () => {\n\ttest.use({ serviceWorkers: 'block' });\n${inside}});\n`
				)
			).toEqual([]);
			// Off the worker's paths it reaches nothing, whoever calls it.
			expect(one(method.replace('/api/entries/*/pages/*', '/api/library') + calls)).toEqual([]);
		});

		it('that nothing calls is skipped, and one passed on as a value is unread', () => {
			expect(
				one(
					"async function unused(page) {\n\tawait page.route('**/__data.json', (r) => r.continue());\n}\n"
				)
			).toEqual([]);
			expect(
				one(
					"async function passed(page) {\n\tawait page.route('**/__data.json', (r) => r.continue());\n}\nconst all = [passed];\n"
				)
			).toHaveLength(1);
			// Read where it is written, so a block around it there holds it.
			expect(
				one(
					"test.use({ serviceWorkers: 'block' });\nasync function passed(page) {\n\tawait page.route('**/__data.json', (r) => r.continue());\n}\nconst all = [passed];\n"
				)
			).toEqual([]);
		});
	});
});
