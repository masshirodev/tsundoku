import { damaged } from './refusal.ts';

/**
 * What a field of a record may be (doc/LIBRARY-FILE.md, "The records"). Each
 * kind has two halves. `read` takes the file's value and refuses what isn't
 * one: the file is foreign. `mend` takes the database's and answers the
 * nearest value `read` takes, so a library with something odd in it is saved,
 * and whatever is saved can be opened.
 */

/** Takes a key or a password out of an address (the writer's, over this library's servers). */
export type Clean = (address: string) => string;
export const AS_IS: Clean = (a) => a;

export type Field<T = unknown> = {
	/** What a field left out means, and what isn't written; undefined when it must be there. */
	def: T | undefined;
	read(v: unknown): T;
	mend(v: unknown, clean: Clean): T;
};

const bad = (what: string) => damaged(`a field that isn’t ${what}`);

// SQLite's text ends at a NUL for half its functions.
const NUL = /\0/g;

/** Text of at most `max` characters. */
export function text(max: number, def: string | undefined = ''): Field<string> {
	return {
		def,
		read(v) {
			if (typeof v !== 'string' || v.length > max || v.includes('\0')) throw bad('text');
			return v;
		},
		mend: (v) => (v === null || v === undefined ? '' : String(v).replace(NUL, '').slice(0, max))
	};
}

/** `field`, or null. */
export function orNull<T>(field: Field<T>): Field<T | null> {
	return {
		def: null,
		read: (v) => (v === null ? null : field.read(v)),
		mend: (v, clean) => (v === null || v === undefined ? null : field.mend(v, clean))
	};
}

/** `field`, and the record is refused without it. */
export const needed = <T>(field: Field<T>): Field<T> => ({ ...field, def: undefined });

export function number(min: number, max: number, def: number | undefined = 0): Field<number> {
	return {
		def,
		read(v) {
			if (typeof v !== 'number' || !(v >= min && v <= max)) throw bad('a number in range');
			return v;
		},
		mend: (v) => {
			const n = Number(v);
			return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : (def ?? min);
		}
	};
}

export function whole(min: number, max: number, def: number | undefined = 0): Field<number> {
	const field = number(min, max, def);
	return {
		def,
		read(v) {
			if (!Number.isInteger(v)) throw bad('a whole number');
			return field.read(v);
		},
		mend: (v, clean) => Math.round(field.mend(v, clean))
	};
}

/** The furthest a Date goes, either way. */
const TIME = 8.64e15;
export const time = whole(-TIME, TIME);
export const timeOrNull = orNull(time);
/** A position, a duration, a count: anything a number measures here. */
export const real = number(-1e12, 1e12);
export const realOrNull = orNull(real);
export const count = whole(0, 1e15);
export const countOrNull = orNull(count);

/** 0 and 1 in the database, true or left out in the file. */
export const flag: Field<boolean> = {
	def: false,
	read(v) {
		if (typeof v !== 'boolean') throw bad('yes or no');
		return v;
	},
	mend: (v) => v === 1 || v === true
};

export function oneOf<T extends string>(
	words: readonly T[],
	def: T | undefined = undefined
): Field<T> {
	return {
		def,
		read(v) {
			if (!words.includes(v as T)) throw bad(`one of ${words.join(', ')}`);
			return v as T;
		},
		mend: (v) => (words.includes(v as T) ? (v as T) : (def ?? words[0]))
	};
}

/** One of a few words, or null. A word this version doesn't know is null when it is saved. */
export const oneOfOrNull = <T extends string>(words: readonly T[]): Field<T | null> => ({
	def: null,
	read: (v) => (v === null ? null : oneOf(words).read(v)),
	mend: (v) => (words.includes(v as T) ? (v as T) : null)
});

export function list<T>(field: Field<T>, max: number): Field<T[]> {
	return {
		def: [],
		read(v) {
			if (!Array.isArray(v) || v.length > max) throw bad('a list');
			return v.map((x) => field.read(x));
		},
		mend: (v, clean) => (Array.isArray(v) ? v : []).slice(0, max).map((x) => field.mend(x, clean))
	};
}

export type Shape = Record<string, Field>;
export type Values = Record<string, unknown>;

/** The file's object as the shape's values; a name it doesn't know is passed over. */
export function readShape(shape: Shape, v: unknown): Values {
	if (typeof v !== 'object' || v === null || Array.isArray(v)) throw bad('an object');
	const out: Values = {};
	for (const [name, field] of Object.entries(shape)) {
		// Its own only: `__proto__` and `constructor` are names a file can carry.
		if (Object.hasOwn(v, name)) out[name] = field.read((v as Values)[name]);
		else if (field.def === undefined) throw damaged(`a record without its ${name}`);
		else out[name] = field.def;
	}
	return out;
}

/** At its default, an empty list or object included: it isn't written. */
const isDefault = (field: Field, v: unknown) =>
	field.def !== undefined &&
	(v === field.def || (typeof v === 'object' && v !== null && Object.keys(v).length === 0));

/** The shape's values as the file holds them, each at its default left out. */
export function mendShape(shape: Shape, from: Values, clean: Clean): Values {
	const out: Values = {};
	for (const [name, field] of Object.entries(shape)) {
		const v = field.mend(from[name], clean);
		if (!isDefault(field, v)) out[name] = v;
	}
	return out;
}

export const object = (shape: Shape, def: Values | undefined = undefined): Field<Values> => ({
	def,
	read: (v) => readShape(shape, v),
	mend: (v, clean) =>
		mendShape(shape, typeof v === 'object' && v !== null ? (v as Values) : {}, clean)
});

/** An object whose missing names stay missing: a player's choice, where none and null differ. */
export const some = (shape: Shape): Field<Values> => {
	const own = (v: object, each: (field: Field, x: unknown) => unknown) => {
		const out: Values = {};
		for (const [name, field] of Object.entries(shape))
			if (Object.hasOwn(v, name)) out[name] = each(field, (v as Values)[name]);
		return out;
	};
	return {
		def: undefined,
		read(v) {
			if (typeof v !== 'object' || v === null || Array.isArray(v)) throw bad('an object');
			return own(v, (f, x) => f.read(x));
		},
		mend: (v, clean) =>
			typeof v === 'object' && v !== null ? own(v, (f, x) => f.mend(x, clean)) : {}
	};
};

/** A column that holds JSON text: an object or a list in the file, text again in the database. */
export type JsonField<T> = Field<T> & { json: true };
export function json<T>(field: Field<T>): JsonField<T> {
	return {
		...field,
		json: true,
		mend(v, clean) {
			let parsed: unknown = null;
			try {
				parsed = JSON.parse(String(v));
			} catch {
				// Unreadable text in a column is its field's nothing.
			}
			return field.mend(parsed, clean);
		}
	};
}
export const isJson = (field: Field): boolean => 'json' in field;

// ---- addresses and paths ---------------------------------------------------------------

/** An address's scheme as a browser reads it: spaces and control characters in it don't count. */
// eslint-disable-next-line no-control-regex
const IGNORED = /[\u0000- ]/g;
const schemeOf = (v: string) =>
	/^([a-z][a-z0-9+.-]*):/i.exec(v.slice(0, 200).replace(IGNORED, ''))?.[1].toLowerCase() ?? null;

/** The sign-in an address can carry before its host, `user:password@`. */
const SIGN_IN = /(https?:\/\/)[^/?#\s]*@/gi;
export const withoutSignIn = (v: string) => v.replace(SIGN_IN, '$1');

const ADDRESS = 8_000;

/** An address something may link to or draw: `http:`, `https:`, or one with no scheme (a source's own path). */
export const web: Field<string> = (() => {
	const ok = (v: string) => [null, 'http', 'https'].includes(schemeOf(v));
	const plain = text(ADDRESS);
	return {
		def: '',
		read(v) {
			const t = plain.read(v);
			if (!ok(t)) throw bad('an address of the web');
			return t;
		},
		mend(v, clean) {
			const t = plain.mend(withoutSignIn(clean(String(v ?? ''))), clean);
			return ok(t) ? t : '';
		}
	};
})();

/** What a browser runs or opens on this device, whatever a source calls its chapters. */
const RUN = new Set(
	'javascript vbscript data blob file filesystem about view-source intent content'.split(' ')
);

/**
 * What a source calls a series or a chapter: an address, a key
 * (`mihon:1:/title/2`), or any text of the source's own, `novel:12` included,
 * since a chapter is found again by it. Never a scheme a browser runs.
 */
export const ref: Field<string> = (() => {
	const ok = (v: string) => !RUN.has(schemeOf(v) ?? '');
	const plain = text(ADDRESS);
	return {
		def: '',
		read(v) {
			const t = plain.read(v);
			if (!ok(t)) throw bad('an address');
			return t;
		},
		mend(v, clean) {
			const t = plain.mend(withoutSignIn(clean(String(v ?? ''))), clean);
			return ok(t) ? t : '';
		}
	};
})();

/**
 * Inside the folder it is named from, on any computer: Windows' forms are
 * refused everywhere, since a file saved on Linux is opened on Windows.
 */
export const isInside = (p: string) =>
	!/^[/\\]|^[a-z]:|\\|\0/i.test(p) && !p.split('/').includes('..');

/** A file's place in its series' folder, `''` for none. */
export const path: Field<string> = {
	def: '',
	read(v) {
		const t = text(4_000).read(v);
		if (!isInside(t)) throw bad('a path inside its folder');
		return t;
	},
	mend(v, clean) {
		const t = text(4_000).mend(v, clean);
		return isInside(t) ? t : '';
	}
};

/** The keys that name a folder's or a file's own place, whose rest is a path. */
const PLACE = /^(?:folder|mihon-dir|hentoid-dir|epub):([\s\S]*)$/;

/** A series' origin key (doc/IMPORT-FORMATS.md), or null. One that names a place is checked as a path. */
export const key: Field<string | null> = (() => {
	const ok = (v: string) => {
		const place = PLACE.exec(v)?.[1];
		return v !== '' && (place === undefined || isInside(place));
	};
	return {
		def: null,
		read(v) {
			if (v === null) return null;
			const t = ref.read(v);
			if (!ok(t)) throw bad('a key');
			return t;
		},
		mend(v, clean) {
			const t = ref.mend(v, clean);
			return ok(t) ? t : null;
		}
	};
})();

/** A key that must be there. The writer leaves out a row whose key doesn't stand. */
export const keyNeeded: Field<string> = {
	def: undefined,
	read(v) {
		const k = key.read(v);
		if (k === null) throw bad('a key');
		return k;
	},
	mend: (v, clean) => key.mend(v, clean) ?? ''
};
