/**
 * Waiting (Loading States; doc/WAITING.md): what the time since a tap says
 * to draw. Pure, so the thresholds are tested without a browser.
 *
 * - under 150 ms only the pressed element shows, so a fast answer never
 *   flashes anything;
 * - from 150 ms the header's rule becomes the progress line;
 * - from 1 s the next screen is drawn in outline;
 * - from 10 s a band says the workstation isn't answering (in the web
 *   edition, that it is still working), while the request carries on.
 */
// `__WEB_EDITION__`'s type, for the site's build, whose program has no src/app.d.ts.
import type {} from '../app.d.ts';
import type { Edition } from './library/start.ts';
import { m } from './paraglide/messages.js';
import { editionHere } from './web/room.ts';

export type Phase = 'idle' | 'pressed' | 'line' | 'outline' | 'stalled';

export const LINE_MS = 150;
export const OUTLINE_MS = 1000;
export const STALLED_MS = 10_000;

export function phaseAt(elapsed: number | null): Phase {
	if (elapsed === null) return 'idle';
	if (elapsed >= STALLED_MS) return 'stalled';
	if (elapsed >= OUTLINE_MS) return 'outline';
	if (elapsed >= LINE_MS) return 'line';
	return 'pressed';
}

/** When the phase will next change, so one timer covers the whole wait. */
export function nextChangeIn(elapsed: number): number | null {
	for (const at of [LINE_MS, OUTLINE_MS, STALLED_MS]) if (elapsed < at) return at - elapsed;
	return 1000; // Stalled: once a second, for "ASKED 12 S AGO".
}

/**
 * The line's accent fill: bytes arrived over the response's length, in steps
 * with no easing. Nothing is faked: without a length, or before the first
 * byte, it doesn't move.
 */
export function fillOf(loaded: number, total: number): number {
	if (total <= 0 || loaded <= 0) return 0;
	return Math.min(1, loaded / total);
}

/** Where a navigation is going, as far as waiting cares. */
export type Destination =
	| { kind: 'library' }
	| { kind: 'series'; id: number }
	| { kind: 'person'; tag: string }
	| { kind: 'history' }
	| { kind: 'search' }
	| { kind: 'other' };

export function destinationOf(
	url: URL | null | undefined,
	routeId: string | null | undefined
): Destination {
	if (!url) return { kind: 'other' };
	if (routeId === '/series/[id]') return { kind: 'series', id: Number(url.pathname.split('/')[2]) };
	if (routeId === '/history') return { kind: 'history' };
	if (routeId === '/search') return { kind: 'search' };
	if (routeId === '/') {
		const tag = url.searchParams.get('tag');
		return tag ? { kind: 'person', tag } : { kind: 'library' };
	}
	return { kind: 'other' };
}

/** "ASKED 12 S AGO · STILL ASKING". */
/**
 * The band's first line. The self-hosted app's server is the workstation; the
 * web edition's is the reader's own tab, where a long wait is the engine or a
 * source, so it says the work is still going rather than naming a machine.
 */
export const stalledLine = (web: boolean) =>
	web ? '○ STILL WORKING ON IT' : '○ WORKSTATION NOT ANSWERING';

/**
 * The engine not answering, as BROWSE, DOWNLOADS, SEARCH THE SOURCES, a
 * source's SETTINGS and a series' DOWNLOAD row say it: "the extension engine"
 * is one of the few places the app names it (doc/BROWSE.md). Where it runs is
 * the edition's: the self-hosted app's on the workstation, the web edition's
 * in the reader's own tab, THIS PHONE's in the app. A page asks its own edition
 * (`editionHere`); code on a server passes its own.
 */
export const engineDownLine = (web: boolean, on: Edition = editionHere(web)) =>
	`○ NOT ANSWERING · ${engineWhere(on)}`;
const engineWhere = (on: Edition) =>
	on === 'local'
		? m.words_engine_device()
		: `THE EXTENSION ENGINE ${on === 'web' ? 'IN THIS TAB' : 'ON THE WORKSTATION'}`;

/**
 * The same under SOURCES NOT ANSWERING, where a chapter or an episode waits. On
 * a computer's app the server did answer, and the line says so; in a tab and on
 * the phone there is only the engine to name. A tab's and a phone's are said in
 * the reader's language; the workstation's sentence stays a literal here, as
 * every sentence naming the workstation does (tests/web/words.spec.ts counts
 * them). `engineDownLine` keeps `engineWhere`'s words until its band is swept.
 */
export const enginePartLine = (on: Edition) =>
	on === 'self'
		? 'THE WORKSTATION ANSWERED · THE PART THAT TALKS TO SOURCES DID NOT'
		: m.waiting_engine_not_answering({
				where: on === 'local' ? m.words_engine_device() : m.waiting_engine_tab()
			});

/**
 * What an engine that is starting is doing (handoff `web-edition-states`, the
 * Engine boards). Functions, not constants: a message is said in the language
 * of the call, never of the import.
 */
export const engineSteps = () => [
	m.engine_step_loading(),
	m.engine_step_classes(),
	m.engine_step_first_call()
];

/** The engine-starting band's first line: only ever the web edition's. */
export const engineStarting = () => m.engine_starting();

/**
 * Its second: the step it is on (1 to 3), how long since the start began, and
 * what a start takes, since each visit has one.
 */
export function engineStartingLine(step: 1 | 2 | 3, elapsed: number): string {
	const steps = engineSteps();
	return m.engine_starting_line({
		step,
		of: steps.length,
		what: steps[step - 1],
		s: Math.max(0, Math.floor(elapsed / 1000))
	});
}

export const askedLine = (elapsed: number) =>
	`ASKED ${Math.floor(elapsed / 1000)} S AGO · STILL ASKING`;
