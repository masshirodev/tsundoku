// The calls into the engine, one at a time (doc/WEB-EDITION.md, "The engine").
//
// CheerpJ runs one call from JavaScript into Java at a time: a second one made
// while the first is still running fails with "Java code still running, check
// for a missing 'await'". The server worker sends calls as they come (a browse
// grid asks for its 32 covers at once), so web/engine-worker.js puts them
// through this queue instead of straight into Java. Found in Firefox on
// 2026-11-26: covers crashed, and opening a series stalled or failed with them.
//
// A page's call (a list, a series, a chapter) goes before a waiting cover or
// video slice, so opening a series never waits behind a grid of covers. Pages
// and covers each go first come, first served. Covers and a video's slices take
// turns, so an episode playing never starves a grid.
//
// A video's slices go by when their stream was first asked for, newest first.
// After a seek the segment of the old place is still being read to its end:
// a page that gives up a request tells its service worker nothing. Its next
// slice is asked only when the last has landed (web/engine-port.js, inSlices),
// so it is always the call queued last, and by that order the segment being
// watched would wait for it. So a slice that starts where an answered one ended
// goes on from it and keeps its rank; any other is a new start, and ranks first.

//
// A page of a chapter being downloaded looks like any other picture, so the
// downloader says what it is (DOWNLOAD_HEADER, src/lib/server/engine/worker.ts)
// and it waits in a line of its own, behind everything: a reader turning pages
// is never behind a queue of chapters. It still moves, since one that has
// been passed DOWNLOAD_PASSES times goes next, or an episode playing for an
// hour would hold the queue for an hour.

import { decodeHead, encodeHead } from './engine-frame.js';

/** Marks a download's call; taken off before the engine sees it. */
export const DOWNLOAD_HEADER = 'x-tsundoku-download';

/** How many pictures and slices of video may go before a download that waits. Pages always may. */
export const DOWNLOAD_PASSES = 12;

/**
 * A call's frame as the engine takes it, and whether it is a download's.
 * @param {string} head
 * @returns {{ head: string, download: boolean }}
 */
export function unmarked(head) {
	// Most calls have no mark, and a frame is short: looked for before it is taken apart.
	if (!head.toLowerCase().includes(`\n${DOWNLOAD_HEADER}:`)) return { head, download: false };
	const { method, url, headers } = decodeHead(head);
	return {
		head: encodeHead(
			method,
			url,
			headers.filter(([k]) => k.toLowerCase() !== DOWNLOAD_HEADER)
		),
		download: true
	};
}

/** A request frame's path, without its query. @param {string} head */
function siteOfFrame(head) {
	try {
		return new URL(head.split('\n', 2)[1] ?? '', 'http://engine').pathname;
	} catch {
		return '';
	}
}

/** Whether a media call is a video's, not a picture's. @param {string} head */
const isVideo = (head) => /^\/video\//i.test(siteOfFrame(head));

/** A video call's range as it was asked, or null: none, or one with no start. @param {string} head */
function rangeAsked(head) {
	const range = decodeHead(head).headers.find(([k]) => k.toLowerCase() === 'range')?.[1] ?? '';
	const m = /^bytes=(\d+)-(\d*)$/.exec(range);
	return m && { start: Number(m[1]), end: m[2] === '' ? null : Number(m[2]) };
}

/**
 * The byte after the last one [answer] holds, or null when nothing can go on
 * from it: not a part of a file, or the file's last. A host may send less than
 * was asked, so its own word comes first.
 * @param {string} head
 * @param {string} answer
 */
function endOf(head, answer) {
	if (!answer.startsWith('206\n')) return null;
	const says = answer.slice(0, answer.indexOf('\n\n'));
	const m = /^content-range:\s*bytes\s+\d+-(\d+)\/(\d+|\*)\s*$/im.exec(says);
	if (m) return m[2] !== '*' && Number(m[1]) + 1 >= Number(m[2]) ? null : Number(m[1]) + 1;
	const end = rangeAsked(head)?.end;
	return end == null ? null : end + 1;
}

/**
 * How many more video answers the end of one is remembered for. The slice that
 * goes on from it is asked the moment it lands, so it comes within the next one
 * or two. Kept longer, a seek back to where an old slice ended would be taken
 * for the old stream going on, and wait behind the place it left.
 */
const KEPT_ANSWERS = 4;

/** Whether a request frame (web/engine-frame.js: METHOD, then the URL) is media. @param {string} head */
export function isMedia(head) {
	const url = head.split('\n', 2)[1] ?? '';
	let path = url;
	try {
		path = new URL(url).pathname;
	} catch {
		// Not a whole URL: the path as given.
	}
	return /^\/(?:image|video)\//i.test(path);
}

/**
 * Words for a failure that never throws: a Java exception is not a
 * JavaScript one, and String() on it can throw.
 * @param {unknown} e
 */
function why(e) {
	try {
		return e instanceof Error ? e.message : String(e);
	} catch {
		return 'the engine failed';
	}
}

/**
 * @template T
 * @param {(head: string, body: string) => Promise<string>} handle the call into Java
 * @param {{ onTiming?: (t: { kind: 'call', path: string, waited: number, ran: number, [k: string]: unknown }) => void,
 *   profile?: { begin(at: number): T, end(call: T, ran: number, at: number): object },
 *   now?: () => number }} [options] `onTiming` hears each call's wait and run (web/timing.js);
 *   `profile`, told when each call into Java begins and answers, adds where its run
 *   went to the same record (web/engine-profile.js)
 * @returns {(head: string, body: string) => Promise<string>} the same call, queued;
 *   a call that throws answers `ERR <why>` (web/engine-frame.js) instead
 */
export function engineQueue(handle, { onTiming, profile, now = () => performance.now() } = {}) {
	/** @typedef {{ head: string, body: string, done: (answer: string) => void, queued: number, rank: number }} Call */
	/** @type {Call[]} */
	const pages = [];
	/** @type {Call[]} */
	const pictures = [];
	/** @type {Call[]} */
	const video = [];
	/** @type {Call[]} */
	const downloads = [];
	/** Pictures and slices that went since the last download did, while one waited. */
	let passed = 0;
	let running = false;
	/** Whether the last media call was a video's: the next is a picture's, if one waits. */
	let videoLast = false;

	/** The rank of the last stream started: higher is newer. */
	let newest = 0;
	/** Where the last answers ended, oldest first: at most KEPT_ANSWERS of them.
	 * @type {{ path: string, next: number, rank: number }[]} */
	const ends = [];

	/** A video call's rank: its stream's, when it goes on from one. @param {string} head */
	function rankOf(head) {
		const start = rangeAsked(head)?.start;
		const path = siteOfFrame(head);
		const i = ends.findIndex((e) => e.path === path && e.next === start);
		return i < 0 ? ++newest : ends.splice(i, 1)[0].rank;
	}

	/** Keeps where a video call's answer ended, for the slice that goes on from it. @param {Call} call @param {string} answer */
	function keepEnd(call, answer) {
		const next = endOf(call.head, answer);
		// Every answer ages the ones before it, one that can't go on included.
		ends.push({ path: siteOfFrame(call.head), next: next ?? -1, rank: call.rank });
		if (ends.length > KEPT_ANSWERS) ends.shift();
	}

	/** Takes the waiting video call of the newest stream, and of one stream the first asked. */
	function nextVideo() {
		let at = 0;
		for (let i = 1; i < video.length; i++) if (video[i].rank > video[at].rank) at = i;
		return video.splice(at, 1)[0];
	}

	/** The call to run now. */
	function following() {
		const page = pages.shift();
		if (page) return page;
		if (downloads.length > 0 && passed >= DOWNLOAD_PASSES) return nextDownload();
		const call = videoLast ? (pictures.shift() ?? nextVideo()) : (nextVideo() ?? pictures.shift());
		if (!call) return nextDownload();
		videoLast = isVideo(call.head);
		if (downloads.length > 0) passed++;
		return call;
	}

	function nextDownload() {
		passed = 0;
		return downloads.shift();
	}

	async function drain() {
		if (running) return;
		running = true;
		try {
			for (let call = following(); call; call = following()) {
				const started = now();
				// Only what the log will hear: without one, the profile is never told.
				const profiled = onTiming && profile ? { call: profile.begin(started) } : null;
				let answer;
				try {
					answer = await handle(call.head, call.body);
				} catch (e) {
					answer = `ERR ${why(e)}`;
				}
				if (onTiming) {
					const ended = now();
					const ran = Math.round(ended - started);
					onTiming({
						kind: 'call',
						path: siteOfFrame(call.head),
						waited: Math.round(started - call.queued),
						ran,
						...(profile && profiled ? profile.end(profiled.call, ran, ended) : {})
					});
				}
				if (isVideo(call.head)) keepEnd(call, answer);
				call.done(answer);
			}
		} finally {
			running = false;
		}
	}

	return (given, body) =>
		new Promise((done) => {
			const { head, download } = unmarked(given);
			const line = download ? downloads : !isMedia(head) ? pages : isVideo(head) ? video : pictures;
			const rank = line === video ? rankOf(head) : 0;
			line.push({ head, body, done, queued: now(), rank });
			void drain();
		});
}
