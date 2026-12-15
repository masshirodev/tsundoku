import { readLocal, writeLocal } from '$lib/settings/local';
import { valueDef } from '$lib/settings/catalog';
import { CURSOR_KEY } from './reader';

/**
 * The player's CURSOR (doc/SETTINGS.md, "03"), a key of its own. The
 * readers keep `tsundoku.reader.cursor`, off by default, and the player is on by
 * default: one key with two defaults made SETTINGS say OFF while the player hid
 * the cursor.
 *
 * Older builds had the player read the readers' key, so a device can hold an
 * answer there that the player must keep honouring: the only way to turn the
 * player's off was to switch the readers' on and off. So the readers' key
 * stands for the player's while the player's is absent: SETTINGS reads it
 * (`fallbackKey` in the catalog, `readValue`), and the player's first open
 * writes it into the player's key (`playerCursorOn`). From then on the two are
 * apart, and stay apart: the player's key is never removed again, since a
 * RESET or an ON on the SETTINGS row writes its default out (`writeValue`).
 */
export const PLAYER_CURSOR_KEY = valueDef('anime.cursor').key;
/**
 * Set by older builds once they had carried the readers' answer over, whether
 * there was one or not. A device that has it and no player's key carried
 * nothing, or was RESET before resets wrote the default out: either way its
 * player was ON and apart from the readers, so it takes ON, not the readers'
 * answer of today.
 */
const CARRIED_KEY = 'tsundoku:anime:cursor.carried';

/** Whether the player hides the cursor with its controls, on this device. */
export function playerCursorOn(): boolean {
	if (readLocal<boolean | null>(PLAYER_CURSOR_KEY, null) === null) {
		const shared = readLocal<boolean | null>(CURSOR_KEY, null);
		const carried = readLocal<boolean>(CARRIED_KEY, false);
		writeLocal(PLAYER_CURSOR_KEY, carried ? true : (shared ?? true));
	}
	return readLocal<boolean>(PLAYER_CURSOR_KEY, true);
}
