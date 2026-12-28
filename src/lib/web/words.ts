import type { Edition } from '../library/start.ts';
import { m } from '../paraglide/messages.js';

/**
 * The sentences that name the machine the server runs on (doc/WEB-EDITION.md,
 * "Where a sentence says the server is"). In the self-hosted app that machine is
 * the workstation. In a tab (`web`) and on THIS PHONE (`local`) there is no
 * other machine: the server is in the browser that draws the page, so a line
 * about it names tsundoku, this browser or this device.
 *
 * Every function takes the edition, so it reads the same in a page
 * (`editionHere()`), on the server (`edition()`) and in a spec. The self-hosted
 * answer is the sentence the app has always said; the others are messages, asked
 * for when they are drawn. A new sentence that would name the workstation gets
 * its function here: tests/web/words.spec.ts goes red for one written elsewhere.
 */

// ---- the server did not answer -----------------------------------------------

/** A read that got nothing back, or the reason after what failed. */
export const noAnswer = (on: Edition): string =>
	on === 'self' ? 'THE WORKSTATION DID NOT ANSWER' : m.words_no_answer();

/** The same under a page that did not load, where the line has no article. */
export const pageNoAnswer = (on: Edition): string =>
	on === 'self' ? 'WORKSTATION DID NOT ANSWER' : m.words_no_answer();

/**
 * A band's reason under a value not saved: it is sent again by itself. [waits]:
 * it waits on this device, on the outbox, which sends it when the workstation
 * answers (doc/OFFLINE.md, "Saves on it"). Only the self-hosted app's saves
 * wait: a tab's server is never out of reach.
 */
export const saveNoAnswer = (on: Edition, waits = false): string =>
	on === 'self'
		? waits
			? 'WAITS ON THIS DEVICE · SENT WHEN THE WORKSTATION ANSWERS'
			: 'WORKSTATION DID NOT ANSWER · TRIES AGAIN WITH THE NEXT REQUEST'
		: m.words_tries_again();

/** A search or a comparison that got nothing back, inside a longer line. */
export const unanswered = (on: Edition): string =>
	on === 'self' ? 'the workstation did not answer' : m.words_unanswered();

/** One that got an error's number back. */
export const answered = (on: Edition, status: number): string =>
	on === 'self' ? `the workstation answered ${status}` : m.words_answered({ status });

/** Either of those two as a sentence of its own. */
export const asSentence = (line: string): string =>
	line.startsWith('the ') ? `T${line.slice(1)}` : line;

/**
 * Whether a request had no answer at all. In a tab the relay answers for a
 * server that went with its tab (`lostAnswer`, takeover.ts): a 503 in plain
 * words, where the app's own 503 (a catalogue out of reach) is JSON. Taken for a
 * refusal, it would deny a write that may have been made.
 */
export const nobodyAnswered = (
	on: Edition,
	answer: Pick<Response, 'status' | 'headers'> | null
): boolean =>
	!answer ||
	(on !== 'self' &&
		answer.status === 503 &&
		!/json/.test(answer.headers.get('content-type') ?? ''));

/** What a write was, as the self-hosted app says it failed. */
const FAILED = {
	change: 'NOTHING CHANGED',
	group: 'DID NOT GROUP',
	delete: 'NOT DELETED',
	colour: 'COLOUR NOT CHANGED',
	back: 'NOT BROUGHT BACK',
	undo: 'NOT PUT BACK',
	keep: 'NOT KEPT'
} as const;
export type Write = keyof typeof FAILED;

/**
 * What became of a write nobody answered. On a computer's app the request never
 * got there. In a tab the server can go with the tab that ran it after the write
 * was done and before it was said (doc/WEB-EDITION.md, "Taking over"), so the
 * line says it is not known, never that it did not happen.
 */
export function unsure(on: Edition, what: Write): string {
	if (on === 'self') return FAILED[what];
	if (what === 'group') return m.words_unsure_group();
	if (what === 'delete') return m.words_unsure_delete();
	if (what === 'colour') return m.words_unsure_colour();
	if (what === 'keep') return m.words_unsure_keep();
	if (what === 'change') return m.words_unsure_change();
	return m.words_unsure_undo();
}

/** "NOT DELETED · THE WORKSTATION DID NOT ANSWER". */
export const notDone = (on: Edition, what: Write): string =>
	`${unsure(on, what)} · ${noAnswer(on)}`;

/** "THE WORKSTATION DID NOT ANSWER · NOTHING CHANGED". */
export const noChange = (on: Edition): string => `${noAnswer(on)} · ${unsure(on, 'change')}`;

/** The server answered, and the answer was no. */
export const refusedIt = (on: Edition): string =>
	on === 'self' ? 'THE WORKSTATION REFUSED IT' : m.words_refused();

/** A decision the server could not carry out. */
export const couldNot = (on: Edition): string =>
	on === 'self' ? 'THE WORKSTATION COULDN’T CARRY THAT OUT' : m.words_could_not();

/** A quote that waits on the device to be sent. */
export const waitsToGo = (on: Edition): string =>
	on === 'self'
		? '○ WAITING TO BE SENT · ON THIS DEVICE UNTIL THE WORKSTATION ANSWERS'
		: m.words_waits_to_go();

// ---- what is out of reach ----------------------------------------------------

/**
 * Drawn only while the server is out of reach (`offline.serverOut`), which it
 * never is in a tab or on the phone: there they are not said at all, so they
 * have one answer.
 */
export const SERVER_OUT = {
	/** SETTINGS' scope cells: the value still changes, and waits on this device (doc/SETTINGS.md, "Offline"). */
	all: '○ ALL DEVICES · WAITS HERE FOR THE WORKSTATION',
	default: '○ DEFAULT · WAITS HERE FOR THE WORKSTATION',
	rows: "'S ROWS STILL CHANGE: WHAT THE WORKSTATION KEEPS WAITS ON THIS DEVICE UNTIL IT'S BACK",
	/** The same cells with reveal or incognito on: nothing may wait, so the change needs the workstation. */
	allNeeds: '○ ALL DEVICES · NEEDS THE WORKSTATION',
	defaultNeeds: '○ DEFAULT · NEEDS THE WORKSTATION',
	/** The band's line then: only this device's rows change. */
	rowsNeed: "'S ROWS STILL CHANGE, AND REACH THE WORKSTATION WHEN IT'S BACK",
	linking: '○ OFFLINE · LINKING NEEDS THE WORKSTATION',
	lists: '○ OFFLINE · CHANGES NEED THE WORKSTATION',
	/** The series screen's LISTS strip: STATUS waits on this device (doc/OFFLINE.md, "Saves on it"). */
	listsWait: '○ OFFLINE · STATUS WAITS ON THIS DEVICE · THE REST NEEDS THE WORKSTATION',
	review: 'THE REVIEW NEEDS THE WORKSTATION',
	rest: 'THE REST NEEDS THE WORKSTATION',
	highlight: 'HIGHLIGHT NEEDS THE WORKSTATION',
	look: '○ NEEDS THE WORKSTATION · THE LAST LOOK THIS PAGE HAD',
	meanings: (dictionary: string) =>
		`The words and readings come from this device. The meanings are in ${dictionary} on the workstation, and show once it is reachable.`
} as const;

/** SETTINGS › CATALOGUES with no network: in a tab it is the internet that is missing. */
export const signInsNeed = (on: Edition): string =>
	on === 'self' ? '○ OFFLINE · SIGN-INS NEED THE WORKSTATION' : m.words_signins_need();

/**
 * A page's menu that can't keep or choose it. In a tab and on the phone only a
 * page with no file here is held back, since it is fetched from its source again.
 */
export function pageNeeds(on: Edition, highlight: boolean): string {
	if (on === 'self')
		return highlight ? 'HIGHLIGHTS AND COVERS NEED THE WORKSTATION' : 'COVERS NEED THE WORKSTATION';
	return highlight ? m.words_page_needs() : m.words_covers_need();
}

/** Under `ANILIST UNREACHABLE · LINK STILL WORKS`. */
export const catalogueOut = (on: Edition): string =>
	on === 'self'
		? 'THE WORKSTATION HAS NO INTERNET · SEARCH AGAIN AND PASTE A LINK WAIT FOR IT'
		: m.words_catalogue_out();

/** A chapter or an episode read from its source, with no network: "It opens once …". */
export const opensOnce = (on: Edition, what: string): string =>
	on === 'self' ? `${what} opens once the workstation is reachable.` : m.words_opens_once({ what });
/** The same for the chapter on screen, whose name the sentence before it said. */
export const thisOpensOnce = (on: Edition): string =>
	on === 'self' ? 'It opens once the workstation is reachable.' : m.words_this_opens_once();
export const playsOnce = (on: Edition, what: string): string =>
	on === 'self' ? `${what} plays once the workstation is reachable.` : m.words_plays_once({ what });
/** The same for the episode on screen; only the self-hosted app's devices keep episodes. */
export const thisPlaysOnce = (on: Edition): string =>
	on === 'self'
		? 'It plays once the workstation is reachable. Downloaded episodes the device keeps play offline.'
		: m.words_this_plays_once();

/** The next chapter has no file and nothing reads it online. */
export const notHere = (on: Edition, title: string): string =>
	on === 'self'
		? `${title} isn't on the workstation: it was read online, or hasn't been copied over yet. A scan picks it up once it is.`
		: m.words_not_here({ title });

/** DID NOT OPEN: the book's file is gone, and the server did not answer for it. */
export const fileGone = (on: Edition): string =>
	on === 'self'
		? 'The workstation has no file at this place any more. A rescan will mark it not downloaded.'
		: m.words_file_gone();
export const bookNoAnswer = (on: Edition): string =>
	on === 'self'
		? 'The workstation did not answer, and this book isn’t kept on the tablet yet.'
		: m.words_book_no_answer();

// ---- where a thing is --------------------------------------------------------

/** "ON THE WORKSTATION", "IN THIS BROWSER", "ON THIS DEVICE": the highlights' disk line. */
export const place = (on: Edition): string =>
	on === 'self' ? 'ON THE WORKSTATION' : on === 'web' ? m.words_in_browser() : m.downloads_place();
export const keptPlace = (on: Edition): string =>
	on === 'self'
		? 'KEPT ON THE WORKSTATION'
		: on === 'web'
			? m.words_kept_browser()
			: m.words_kept_device();
/** SETTINGS' REPORT: whose logs the file holds. */
export const logsPlace = (on: Edition): string =>
	on === 'self' ? "THIS COMPUTER'S LOGS" : place(on);
/** A page's copy. */
export const copyPlace = (on: Edition): string =>
	on === 'self'
		? 'A COPY ON THE WORKSTATION'
		: on === 'web'
			? m.words_copy_browser()
			: m.words_copy_device();

/** SETTINGS' legend under ALL DEVICES: a library in one browser has one value for itself, nowhere else. */
export const oneValue = (on: Edition): string =>
	`${keptPlace(on)} · ${on === 'self' ? 'ONE VALUE EVERYWHERE' : m.words_one_value()}`;

/** SETTINGS' scope cell of a row whose value is a default each device may override: a library in one browser has one device. */
export const defaultScope = (on: Edition): string =>
	on === 'self' ? 'DEFAULT · EVERY DEVICE' : m.words_default_scope();

/**
 * SETTINGS' scope cell of a row kept for the whole library, and the legend's
 * word for it: on the self-hosted app the library serves every device; a
 * library in one browser has one device, so there it is FOR THE LIBRARY, as
 * `defaultScope` says it. Unlike its neighbours, the self-hosted answer is a
 * message, not English written here: ALL DEVICES names no workstation and
 * already reads TODOS OS DISPOSITIVOS in Portuguese (doc/I18N.md, "Limits",
 * keeps English only for the sentences that name the machine).
 */
export const allScope = (on: Edition): string =>
	on === 'self' ? m.settings_scope_all() : m.words_scope_library();

/** SETTINGS' WEBVIEW row, where no launcher holds its switch: who decides whether those extensions get a browser. */
export const webviewWhere = (on: Edition): string =>
	on === 'self'
		? 'SET WHERE THE ENGINE IS STARTED (ENGINE_WEBVIEW)'
		: on === 'web'
			? m.words_webview_tab()
			: m.words_webview_phone();

/** The foot of the player's LOOK. */
export const lookKept = (on: Edition): string =>
	on === 'self'
		? "THE LIBRARY'S LOOK · EVERY DEVICE, THE TV TOO · KEPT ON THE WORKSTATION · ALSO IN SETTINGS › WATCHING"
		: m.words_look({ kept: keptPlace(on) });

/**
 * What a DELETE does with the files. [one] is a series or a book, whose own
 * files are known to be this device's; a selection across the library can hold
 * both kinds, so its line is true of both.
 */
export const filesOf = (on: Edition, one: boolean): string =>
	on === 'self'
		? `${one ? 'ITS' : 'THEIR'} FILES MOVE TO THE TRASH FOLDER ON THE WORKSTATION.`
		: one
			? m.delete_files_erased()
			: m.words_files_erased();

/**
 * DUPLICATES' KEEP: what becomes of the other copy. On a computer it goes to
 * the trash folder; in a tab and on THIS PHONE there is no trash, and the
 * copy only leaves the library: a file of the reader's own (a picked folder's)
 * stays where it is, one downloaded here is erased (`moveToTrash`, delete.ts).
 */
export const toTrash = (on: Edition): string =>
	on === 'self' ? 'TO TRASH' : m.words_dupes_leaves();
/** The band after KEEP: "KEPT A · B TO THE TRASH". */
export const keptOne = (on: Edition, kept: string, other: string): string =>
	on === 'self' ? `KEPT ${kept} · ${other} TO THE TRASH` : m.words_dupes_kept({ kept, other });
/** What becomes of the files of many settled together, on the sheet that asks. */
export const filesOfMany = (on: Edition): string =>
	on === 'self'
		? 'THEIR FILES MOVE TO THE TRASH FOLDER ON THE WORKSTATION. THE SPACE IS BACK WHEN YOU EMPTY IT.'
		: on === 'web'
			? m.many_files_web()
			: m.many_files_local();
/** A KEEP the library's state could not carry. */
export const keepRefused = (on: Edition): string =>
	on === 'self'
		? 'A BOOK CAN’T GO TO THE TRASH · THE PAIR ISN’T WHAT IT WAS'
		: m.words_dupes_keep_refused();

/** The library's band while it reads the files. */
export const scanning = (on: Edition): string =>
	on === 'self' ? 'SCANNING ON WORKSTATION' : m.words_scanning();
/** The first line of RESCAN's question. */
export const rescanReads = (on: Edition): string =>
	on === 'self' ? m.nav_rescan_reads() : m.words_rescan_reads();

// ---- a source's site checks a new visitor --------------------------------------

/** The check is of whoever asks: the workstation, or this browser or device. */
export const checking = (on: Edition): string =>
	on === 'self'
		? 'THE SOURCE IS CHECKING THE WORKSTATION'
		: on === 'web'
			? m.words_checking_browser()
			: m.words_checking_device();
/** How long a passed check holds: the end of "its chapters open in seconds …". */
export const checkHolds = (on: Edition): string =>
	on === 'self'
		? 'until the workstation restarts'
		: on === 'web'
			? m.words_check_browser()
			: m.words_check_device();

// ---- what an edition hasn't got ------------------------------------------------

/**
 * The lookup panel where no dictionary is (doc/PARITY.md): the words are still
 * split on the device. Null on the self-hosted app, whose panel says only
 * whether the dictionary had the word.
 */
export const noDictionary = (on: Edition, name: string): { title: string; body: string } | null =>
	on === 'self' ? null : { title: m.words_no_dictionary(), body: m.words_no_meanings({ name }) };
