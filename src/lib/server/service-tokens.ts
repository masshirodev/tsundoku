import { clearSetting, getSetting, setSetting } from './settings.ts';

/**
 * The Ranobe and Kumiko tokens typed in SETTINGS › CATALOGUES
 * (doc/SECRETS.md, "Typed in SETTINGS"). The TMDB key's rule, copied
 * (tmdb-key.ts): a `settings` row in this install's own database, never
 * `.env`, which is the reader's own and only ever appended to. That database
 * is where the reader is: this browser's in the web edition, the app's on
 * THIS PHONE, the computer's otherwise, so a typed token stays on the device
 * that typed it.
 *
 * **The environment wins** (`RANOBE_TOKEN`; `KUMIKO_TOKEN` with
 * `KUMIKO_DECK`), so a token set there is never overridden or removed from a
 * screen: the row then says it is set there. A saved token is never shown
 * again, only its last four characters.
 */

export type TokenSource = 'env' | 'saved' | null;

export type TokenRow = {
	/** Where the token in use comes from: the environment, SETTINGS, or nowhere. */
	source: TokenSource;
	/** The last four characters, so two tokens can be told apart; '' with none. */
	endsIn: string;
};

const env = (name: string) => (process.env[name] ?? '').trim();

// ---- Ranobe -------------------------------------------------------------------------------------

/** Ranobe's token in use: the environment's, else the one typed here, else ''. */
export function ranobeToken(): string {
	return env('RANOBE_TOKEN') || getSetting('ranobe_token').trim();
}

export function ranobeTokenRow(): TokenRow {
	const fromEnv = env('RANOBE_TOKEN');
	const saved = getSetting('ranobe_token').trim();
	const token = fromEnv || saved;
	return { source: fromEnv ? 'env' : saved ? 'saved' : null, endsIn: token.slice(-4) };
}

/**
 * SAVE on Ranobe's row: checked first, with the one read the reader's token
 * makes that names no work (`GET /me/library`, ranobe.ts), and kept only if
 * Ranobe takes it; a refused token writes nothing, and the one in use stays.
 * Offline, the check throws: nothing is written and the screen says SAVE
 * waits for the connection. `check` is ranobe.ts's; it is passed in so this
 * file reads no network of its own.
 */
export async function saveRanobeToken(
	raw: string,
	check: (token: string) => Promise<'ok' | 'refused'>
): Promise<'ok' | 'refused' | 'empty'> {
	const token = raw.trim();
	if (!token) return 'empty';
	if ((await check(token)) === 'refused') return 'refused';
	setSetting('ranobe_token', token);
	return 'ok';
}

/** REMOVE on Ranobe's row: the token goes, and only the token; links and what was sent stay. */
export function removeRanobeToken(): void {
	clearSetting('ranobe_token');
}

// ---- Kumiko -------------------------------------------------------------------------------------

export type KumikoRow = TokenRow & {
	/** The deck words go to; '' with none. Not a secret: it is shown. */
	deck: string;
};

/**
 * The token and deck words are sent with. The environment's pair wins as soon
 * as it names a token: its deck is then `KUMIKO_DECK` alone, never one typed
 * here, so a pair is never half the environment's and half a screen's. A token
 * without a deck sends nothing, as before.
 */
export function kumikoAccount(): { token: string; deck: string; source: TokenSource } {
	const token = env('KUMIKO_TOKEN');
	if (token) return { token, deck: env('KUMIKO_DECK'), source: 'env' };
	const saved = getSetting('kumiko_token').trim();
	return saved
		? { token: saved, deck: getSetting('kumiko_deck').trim(), source: 'saved' }
		: { token: '', deck: '', source: null };
}

export function kumikoRow(): KumikoRow {
	const a = kumikoAccount();
	return { source: a.source, endsIn: a.token.slice(-4), deck: a.deck };
}

/**
 * SAVE on Kumiko's row: a token and the deck its words go to, both needed.
 * Unchecked: nothing in tsundoku reads a Kumiko token's account or decks, so
 * the first SEND is the check, and a refused one says KUMIKO DID NOT ANSWER
 * and keeps the words, as a missing deck would.
 */
export function saveKumiko(rawToken: string, rawDeck: string): 'ok' | 'empty' {
	const token = rawToken.trim();
	const deck = rawDeck.trim();
	if (!token || !deck) return 'empty';
	setSetting('kumiko_token', token);
	setSetting('kumiko_deck', deck);
	return 'ok';
}

/** REMOVE on Kumiko's row: the token and its deck; the words and what was sent stay. */
export function removeKumiko(): void {
	clearSetting('kumiko_token');
	clearSetting('kumiko_deck');
}
