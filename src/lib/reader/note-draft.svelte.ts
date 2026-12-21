/**
 * A highlight's note as its sheet edits it (doc/HIGHLIGHTS.md): the page
 * sheet's, the quote sheet's and a clip's alike, so all three keep the words
 * the same way.
 *
 * - `save()` sends the words when they differ from what was saved (trimmed),
 *   one save at a time: a second waits for the first and then compares again,
 *   so a blur and a close don't send the same words twice.
 * - `close()` saves first. A failed save keeps the sheet open **once**, with
 *   the words and NOTE NOT SAVED; closing again with the same words lets them
 *   go, so a workstation that is away cannot hold the sheet. New words typed
 *   after that are kept once more.
 * - `close(true)` closes at once, the words sent on their way unanswered
 *   (`keepalive`).
 * - `destroy()`, the sheet going with no close (BACK, a chapter opening, the
 *   page leaving): words not yet saved go with `keepalive`, unanswered.
 *
 * `save(text, { keepalive })` is the sheet's own send: it answers whether the
 * workstation (or the device's queue) took the words.
 */
export type NoteSave = (text: string, o: { keepalive: boolean }) => Promise<boolean>;

export type NoteDraft = {
	/** What the field holds. */
	note: string;
	/** What the workstation has. */
	readonly saved: string;
	/** The last save didn't go through: NOTE NOT SAVED. */
	readonly failed: boolean;
	save(): Promise<boolean>;
	/** Answers whether the sheet closes now; true once at most. */
	close(now?: boolean): Promise<boolean>;
	destroy(): void;
};

export function noteDraft(send: NoteSave, start: string): NoteDraft {
	let note = $state(start);
	let saved = $state(start);
	let failed = $state(false);
	/** The words a close kept after a failed save: closing again with these lets them go. */
	let keptByClose: string | null = null;
	let closed = false;
	/** A save on its way: the blur's, when ✕ is pressed straight from the field. */
	let pending: Promise<boolean> | null = null;

	const sent = (text: string, keepalive: boolean) => send(text, { keepalive }).catch(() => false);
	const unsaved = () => note.trim() !== saved.trim();

	async function save(): Promise<boolean> {
		while (pending) await pending;
		const text = note;
		if (text.trim() === saved.trim()) return true;
		pending = sent(text, false);
		const ok = await pending;
		pending = null;
		failed = !ok;
		if (ok) saved = text;
		return ok;
	}

	return {
		get note() {
			return note;
		},
		set note(v: string) {
			note = v;
		},
		get saved() {
			return saved;
		},
		get failed() {
			return failed;
		},
		save,
		async close(now = false) {
			if (closed) return false;
			if (now) {
				closed = true;
				if (unsaved()) void sent(note, true);
				return true;
			}
			const ok = await save();
			if (closed) return false;
			if (!ok && keptByClose !== note) {
				keptByClose = note;
				return false;
			}
			closed = true;
			return true;
		},
		destroy() {
			if (closed) return;
			closed = true;
			if (unsaved()) void sent(note, true);
		}
	};
}
