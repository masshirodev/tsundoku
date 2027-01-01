/**
 * An HLS playlist as an episode kept in a tab reads it (doc/ANIME.md,
 * "Downloading", in a tab): what it is made of, so the lane knows before it
 * asks for a byte whether it can keep it, and how much room it needs. No
 * mediabunny here: this runs in Node's specs as it is.
 */

/** A master's variant: its URI, its bits a second, and its picture's height from `RESOLUTION`, when it says. */
export type Variant = { uri: string; bandwidth: number; height: number | null };

export type Playlist =
	| {
			kind: 'master';
			variants: Variant[];
			/** An audio rendition of its own (`#EXT-X-MEDIA:TYPE=AUDIO` with a URI): separate audio. */
			separateAudio: boolean;
	  }
	| {
			kind: 'media';
			/** `#EXT-X-MAP`: fragmented MP4 segments, which carry their index in that init. */
			map: boolean;
			/** `#EXT-X-KEY`'s METHOD, when it is anything but NONE. */
			key: string | null;
			segments: { uri: string; length: number | null }[];
			/** The sum of `#EXTINF`. */
			seconds: number;
	  };

/** An attribute's value on a tag's line, quoted or not. */
function attr(line: string, name: string): string | null {
	const m = new RegExp(`(?:^|[:,])${name}=(?:"([^"]*)"|([^,]*))`).exec(line);
	return m ? (m[1] ?? m[2]) : null;
}

/** Reads a playlist's text; null when it is none. */
export function readPlaylist(text: string): Playlist | null {
	const lines = text.split(/\r?\n/).map((l) => l.trim());
	if (lines[0] !== '#EXTM3U') return null;
	if (lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))) {
		const variants: Variant[] = [];
		lines.forEach((l, i) => {
			if (!l.startsWith('#EXT-X-STREAM-INF')) return;
			const uri = lines.slice(i + 1).find((n) => n && !n.startsWith('#'));
			const height = /^\d+x(\d+)$/.exec(attr(l, 'RESOLUTION') ?? '')?.[1];
			if (uri)
				variants.push({
					uri,
					bandwidth: Number(attr(l, 'BANDWIDTH') ?? 0) || 0,
					height: height === undefined ? null : Number(height)
				});
		});
		const separateAudio = lines.some(
			(l) => l.startsWith('#EXT-X-MEDIA') && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'URI') !== null
		);
		return { kind: 'master', variants, separateAudio };
	}
	let key: string | null = null;
	let map = false;
	let seconds = 0;
	let length: number | null = null;
	const segments: { uri: string; length: number | null }[] = [];
	for (const l of lines) {
		if (l.startsWith('#EXT-X-KEY')) {
			const method = attr(l, 'METHOD');
			key = method && method !== 'NONE' ? method : key;
		} else if (l.startsWith('#EXT-X-MAP')) map = true;
		else if (l.startsWith('#EXTINF:')) seconds += Number.parseFloat(l.slice(8)) || 0;
		else if (l.startsWith('#EXT-X-BYTERANGE:')) length = Number(l.slice(17).split('@')[0]) || null;
		else if (l && !l.startsWith('#')) {
			segments.push({ uri: l, length });
			length = null;
		}
	}
	return { kind: 'media', map, key, segments, seconds };
}

/** The variant a kept episode takes from a master playlist: the one with the most bits a second. */
export const bestVariant = (variants: Variant[]): Variant | null =>
	variants.reduce<Variant | null>((a, v) => (a && a.bandwidth >= v.bandwidth ? a : v), null);

/**
 * The variant a clip reads from a master playlist: the one whose picture is
 * nearest [height], the QUALITY on the screen, by the rule a computer's clip
 * reads a master by (`pickVariant`, highlights/clips.ts): a tie goes to the
 * first in the playlist, and a variant that names no `RESOLUTION` reads as 0.
 */
export const nearestVariant = (variants: Variant[], height: number): Variant | null =>
	variants.reduce<Variant | null>(
		(a, v) =>
			a && Math.abs((a.height ?? 0) - height) <= Math.abs((v.height ?? 0) - height) ? a : v,
		null
	);

/**
 * How many bytes a playlist's episode likely is: its segments' own lengths
 * when every one has a byte range, else [first] (the first segment's size, as
 * its host told it) times how many there are. Null when neither is known.
 */
export function likelyBytes(
	p: Extract<Playlist, { kind: 'media' }>,
	first: number | null
): number | null {
	if (p.segments.length > 0 && p.segments.every((s) => s.length !== null))
		return p.segments.reduce((n, s) => n + s.length!, 0);
	return first === null ? null : first * p.segments.length;
}

/** Why a playlist isn't kept in a tab yet, or null when it is. */
export function notYet(p: Playlist): string | null {
	if (p.kind === 'master')
		return p.separateAudio ? 'an HLS with its audio apart isn’t kept in a tab yet' : null;
	if (p.key) return `an HLS encrypted with ${p.key} isn’t kept in a tab yet`;
	if (!p.map) return 'an HLS of MPEG-TS segments isn’t kept in a tab yet';
	return null;
}

/** The total length a 206's `Content-Range` gives, or null. */
export const totalOf = (contentRange: string | null): number | null => {
	const n = Number(/\/(\d+)\s*$/.exec(contentRange ?? '')?.[1]);
	return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * A range no longer than [slice]: an open one (`bytes=N-`, what a reader of a
 * file asks) or none ends a slice on, and a bounded one longer than a slice is
 * cut to it. The asker reads the 206's `Content-Range` and asks again from
 * where it ended, so no answer is ever more than a slice (doc/ANIME.md: an
 * open-ended body would put the whole episode in memory).
 */
export function boundRange(range: string | null, slice: number): string {
	const m = /^bytes=(\d*)-(\d*)$/.exec(range ?? '');
	if (!m || m[1] === '') {
		// No range, or a suffix: from the start, a slice.
		return `bytes=0-${slice - 1}`;
	}
	const from = Number(m[1]);
	const to = m[2] === '' ? Infinity : Number(m[2]);
	return `bytes=${from}-${Math.min(to, from + slice - 1)}`;
}
