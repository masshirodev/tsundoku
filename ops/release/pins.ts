/**
 * What a release bundle carries besides tsundoku itself, pinned in
 * ops/release/versions.json to exact files and their SHA-256 (doc/RELEASE.md,
 * "Pinned"), and the fetch that checks each one.
 *
 * release.ts builds with fetchPinned, through its cache under $RELEASE_DIR:
 * each archive streams to disk, hashed as it comes, within a deadline of its own.
 * `yarn run release --fetch-only` runs checkPins, which fetches every pin of
 * both platforms from its host into a fresh folder and reports each, so a
 * changed or dead pin shows before a build rather than after the app's and the
 * engine's builds. Both read the pins file through readPins, the one way, and
 * so do publish.ts and site/build.ts for FlareSolverr's version: a pin
 * readPins refuses stops all four.
 *
 * Node runs this file with its own type stripping (no build step), so it keeps
 * to relative, extension-ful imports and Node's builtins, and does nothing at
 * load: the spec, publish.ts and site/build.ts import it.
 */
import { createHash } from 'node:crypto';
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	type WriteStream
} from 'node:fs';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

export type Platform = 'win-x64' | 'linux-x64';
export type Pin = { url: string; sha256: string };
export type Component = { version: string; licence: string; source?: string } & Record<
	Platform,
	Pin
>;
export const PLATFORMS: Platform[] = ['win-x64', 'linux-x64'];
/** The components a bundle is built from, in the order a check reports them. */
export const COMPONENTS = ['node', 'jre', 'flaresolverr', 'ffmpeg'] as const;
export type ComponentName = (typeof COMPONENTS)[number];
export type Pins = Record<ComponentName, Component>;

/** The name a pin is kept under: its URL's last segment, whatever a redirect answers. */
export const pinFile = (pin: Pin) => decodeURIComponent(basename(new URL(pin.url).pathname));

/**
 * Whether a kept name is a file of its own inside the folder it is joined onto.
 * The last segment is decoded after it is taken, so `..%2Fcache%2Fx.zip` is
 * `../cache/x.zip`, which the check's fresh folder would resolve into the
 * build's cache, and there read and delete whatever file that is.
 */
export const ownFileName = (name: string) =>
	name !== '' && name !== '.' && name !== '..' && !/[/\\]/.test(name);

/**
 * The pins file's four components, taken by name: the file also holds a
 * `$comment`, and anything else in it is not what a bundle is built from.
 * Refuses a file missing a component, its version or a platform's pin; a pin
 * whose URL does not parse or gives no file name of its own (it ends in a
 * folder, or its last segment is empty or climbs out of the folder it is kept
 * in); and two pins that would be kept under one name, since in the build's
 * cache each would take the other's place, a download every time either is asked.
 */
export function readPins(file: string): Pins {
	const json = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
	const pins = {} as Pins;
	const names = new Map<string, string>();
	for (const name of COMPONENTS) {
		const component = json[name] as Component | undefined;
		if (!component || typeof component !== 'object') throw new Error(`${file}: no ${name}`);
		// publish.ts and the site read it, and the build names files, notices and release.json by it.
		if (typeof component.version !== 'string') throw new Error(`${file}: ${name} has no version`);
		for (const platform of PLATFORMS) {
			const pin = component[platform] as Pin | undefined;
			if (typeof pin?.url !== 'string' || typeof pin.sha256 !== 'string')
				throw new Error(`${file}: ${name} ${platform} has no url and sha256`);
			const kept = keptName(file, `${name} ${platform}`, pin);
			const other = names.get(kept);
			if (other)
				throw new Error(`${file}: ${other} and ${name} ${platform} would both download to ${kept}`);
			names.set(kept, `${name} ${platform}`);
		}
		pins[name] = component;
	}
	return pins;
}

function keptName(file: string, which: string, pin: Pin) {
	let kept: string;
	let path: string;
	try {
		path = new URL(pin.url).pathname;
		kept = pinFile(pin);
	} catch (e) {
		throw new Error(
			`${file}: ${which}'s URL ${JSON.stringify(pin.url)} does not read: ${(e as Error).message}`,
			{ cause: e }
		);
	}
	if (!ownFileName(kept))
		throw new Error(
			`${file}: ${which}'s URL ends in ${JSON.stringify(kept)}, which is not a file name of its own`
		);
	// `…/files/` would be kept as "files": a folder's name, not the file the pin is for.
	if (path.endsWith('/'))
		throw new Error(
			`${file}: ${which}'s URL ends in a folder, ${JSON.stringify(path)}, not a file`
		);
	return kept;
}

export async function sha256(file: string) {
	const h = createHash('sha256');
	for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
	return h.digest('hex');
}

/** A pin that could not be had, with its URL first and why after it. */
export class PinFailure extends Error {
	readonly url: string;
	readonly reason: string;
	constructor(url: string, reason: string) {
		super(`${url}: ${reason}`);
		this.url = url;
		this.reason = reason;
	}
}

type Failure = { message?: string; code?: unknown; cause?: unknown };

/**
 * fetch's own errors name neither the URL nor what went wrong ("fetch failed",
 * "terminated"). The deepest cause does: ECONNREFUSED, UND_ERR_SOCKET for a
 * body cut short, or a proxy's refusal, which arrives two causes down under a
 * DOMException whose numeric code is 0.
 */
function why(e: unknown) {
	const err = e as Failure;
	let deepest: Failure | undefined;
	for (let c = err.cause, n = 0; c && typeof c === 'object' && n < 8; n++) {
		deepest = c as Failure;
		c = deepest.cause;
	}
	const code = typeof deepest?.code === 'string' ? deepest.code : '';
	const detail = [code, deepest?.message].filter(Boolean).join(': ');
	return detail ? `${err.message} (${detail})` : String(err.message ?? e);
}

/**
 * How long one pin may take, from asking to its last byte: the build's and the
 * check's. The archives are tens to hundreds of MB (FlareSolverr's carry a whole
 * Chrome); at 30 minutes a 300 MB one needs about 170 KB/s. Without it a
 * stalled host waits out undici's 300 s per read, and a proxy that closes
 * CONNECTs without answering, for ever.
 */
export const PIN_DEADLINE_MS = 30 * 60_000;

const span = (ms: number) => (ms % 60_000 === 0 ? `${ms / 60_000} min` : `${ms} ms`);

/**
 * A pinned download into `dir`, from there when it is already there, always
 * checked. A download streams to `<file>.part`, hashed as it is written, and is
 * renamed once whole and matching, so a failure or a mismatch leaves no file
 * behind. A file already there whose sum is not the pin's is deleted and
 * downloaded once more, never in a loop: that download matches or fails.
 */
export async function fetchPinned(
	pin: Pin,
	dir: string,
	{
		say = console.log,
		deadlineMs = PIN_DEADLINE_MS
	}: { say?: (line: string) => void; deadlineMs?: number } = {}
): Promise<string> {
	mkdirSync(dir, { recursive: true });
	const file = join(dir, pinFile(pin));
	if (existsSync(file)) {
		const got = await sha256(file);
		if (got === pin.sha256) return file;
		// A pin changed under a name that did not (FlareSolverr's carry no version):
		// the old archive goes, and the pinned one is fetched, once, and checked.
		say(`  ${basename(file)} is not the pinned file (SHA-256 ${got}): downloading it again`);
		rmSync(file);
	} else say(`  downloading ${basename(file)}`);
	await download(pin, file, deadlineMs);
	return file;
}

async function download(pin: Pin, file: string, deadlineMs: number) {
	const part = `${file}.part`;
	const signal = AbortSignal.timeout(deadlineMs);
	// The deadline's words. `signal.aborted` is asked before an error is read any
	// other way: an abort mid-body arrives as the body's own error, not a cut.
	const late = () =>
		new PinFailure(pin.url, `no whole file within ${span(deadlineMs)} (each pin's deadline)`);
	let out: WriteStream | undefined;
	try {
		const r = await fetch(pin.url, { signal }).catch((e: unknown) => {
			throw signal.aborted ? late() : new PinFailure(pin.url, why(e));
		});
		if (!r.ok) {
			await r.body?.cancel().catch(() => {});
			throw new PinFailure(pin.url, String(r.status));
		}
		const h = createHash('sha256');
		// What reading the body threw, if it threw: the network's. Anything else
		// that stops the pipeline is the disk's (ENOSPC, EACCES), and goes up as it is.
		let cut: { error: unknown } | undefined;
		const body = r.body;
		async function* hashed() {
			if (!body) return;
			const reader = body.getReader();
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) return;
					h.update(value);
					yield value;
				}
			} catch (error) {
				cut = { error };
				throw error;
			} finally {
				// When the disk stopped the pipeline first, this lets the connection go.
				reader.cancel().catch(() => {});
			}
		}
		try {
			out = createWriteStream(part);
			await pipeline(hashed, out);
		} catch (e) {
			if (!cut) throw e;
			// The status was fine, and the body can still stop short of its length.
			throw signal.aborted ? late() : new PinFailure(pin.url, `cut short: ${why(cut.error)}`);
		}
		const got = h.digest('hex');
		if (got !== pin.sha256) throw new PinFailure(pin.url, `SHA-256 ${got}, pinned ${pin.sha256}`);
		// Both in one folder, so a rename, never a copy: the file appears whole or not at all.
		renameSync(part, file);
	} catch (e) {
		// The part's file is made when its stream opens, which can come after a body
		// that failed at once: removed before that, it would appear behind us.
		const opening = out;
		if (opening && !opening.closed) await new Promise<void>((ok) => opening.once('close', ok));
		rmSync(part, { force: true });
		throw e;
	}
}

export type Checked = {
	component: ComponentName;
	platform: Platform;
	url: string;
	file: string;
	/** The pinned sum, which the download matched; absent when it failed. */
	sha256?: string;
	/** Why it could not be had: a status, a refused or cut connection, or both sums. */
	failure?: string;
};

/**
 * Every pin, each component on both platforms, downloaded from its host into a
 * fresh folder of its own under `parent` and checked, one after another, never
 * stopping at a failure, each within `deadlineMs`. The folder goes at the end, whatever happened, so a
 * check keeps nothing and never touches what a build keeps: a file `parent`
 * already holds is fetched again all the same.
 */
export async function checkPins(
	pins: Pins,
	parent: string,
	report: (checked: Checked) => void = () => {},
	{ deadlineMs = PIN_DEADLINE_MS }: { deadlineMs?: number } = {}
): Promise<Checked[]> {
	mkdirSync(parent, { recursive: true });
	const dir = mkdtempSync(join(parent, 'fetch-'));
	const results: Checked[] = [];
	try {
		for (const component of COMPONENTS)
			for (const platform of PLATFORMS) {
				const pin = pins[component][platform];
				const checked: Checked = { component, platform, url: pin.url, file: pinFile(pin) };
				try {
					await fetchPinned(pin, dir, { say: () => {}, deadlineMs });
					checked.sha256 = pin.sha256;
					// Each archive goes once checked, so the disk never holds more than one
					// (FlareSolverr's carry a whole Chrome).
					rmSync(join(dir, checked.file), { force: true });
				} catch (e) {
					checked.failure = e instanceof PinFailure ? e.reason : why(e);
				}
				results.push(checked);
				report(checked);
			}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	return results;
}
