import { describe, expect, it, vi } from 'vitest';
import { noteDraft, type NoteSave } from '$lib/reader/note-draft.svelte';

/**
 * The one note draft the page, quote and clip sheets share
 * (src/lib/reader/note-draft.svelte.ts; doc/HIGHLIGHTS.md): a failed save
 * keeps the sheet open once with the words, closing again lets them go, and
 * words not yet saved go with the sheet when it is taken away.
 */

/** A send that answers from `answers` in turn (true after them), recording each call. */
function sender(answers: boolean[] = []) {
	const calls: { text: string; keepalive: boolean }[] = [];
	const send: NoteSave = vi.fn(async (text, { keepalive }) => {
		calls.push({ text, keepalive });
		return answers.shift() ?? true;
	});
	return { send, calls };
}

describe('noteDraft', () => {
	it('sends nothing when the words are what was saved, spaces aside', async () => {
		const { send, calls } = sender();
		const d = noteDraft(send, 'kept');
		d.note = ' kept ';
		expect(await d.save()).toBe(true);
		expect(await d.close()).toBe(true);
		expect(calls).toEqual([]);
	});

	it('keeps the sheet open once after a failed save, with the words', async () => {
		const { send, calls } = sender([false, false]);
		const d = noteDraft(send, '');
		d.note = 'mine';
		expect(await d.close()).toBe(false);
		expect(d.failed).toBe(true);
		expect(d.note).toBe('mine');
		expect(d.saved).toBe('');
		// Closed again with nothing new typed: tried once more, then let go.
		expect(await d.close()).toBe(true);
		expect(calls).toEqual([
			{ text: 'mine', keepalive: false },
			{ text: 'mine', keepalive: false }
		]);
		// Closed for good: nothing more, not even on its way out.
		d.destroy();
		expect(await d.close()).toBe(false);
		expect(calls).toHaveLength(2);
	});

	it('keeps it once more for new words typed after a kept close', async () => {
		const { send } = sender([false, false, false]);
		const d = noteDraft(send, '');
		d.note = 'one';
		expect(await d.close()).toBe(false);
		d.note = 'one and two';
		expect(await d.close()).toBe(false);
		expect(await d.close()).toBe(true);
	});

	it('closes once the save goes through, with what the workstation has', async () => {
		const { send } = sender([false, true]);
		const d = noteDraft(send, '');
		d.note = 'mine';
		expect(await d.close()).toBe(false);
		expect(await d.close()).toBe(true);
		expect(d.saved).toBe('mine');
		expect(d.failed).toBe(false);
	});

	it('sends unsaved words with keepalive when the sheet is taken away', () => {
		const { send, calls } = sender();
		const d = noteDraft(send, 'old');
		d.note = 'new';
		d.destroy();
		expect(calls).toEqual([{ text: 'new', keepalive: true }]);
	});

	it('sends nothing on its way out when everything was saved', async () => {
		const { send, calls } = sender();
		const d = noteDraft(send, '');
		d.note = 'mine';
		await d.save();
		d.destroy();
		expect(calls).toEqual([{ text: 'mine', keepalive: false }]);
	});

	it('closes at once with close(true), the words sent unanswered', async () => {
		const { send, calls } = sender([false]);
		const d = noteDraft(send, '');
		d.note = 'mine';
		expect(await d.close(true)).toBe(true);
		expect(calls).toEqual([{ text: 'mine', keepalive: true }]);
		expect(await d.close()).toBe(false);
	});

	it('sends the same words once when two saves meet (a blur, then a close)', async () => {
		let release: (ok: boolean) => void = () => {};
		const calls: string[] = [];
		const d = noteDraft(
			(text) =>
				new Promise<boolean>((ok) => {
					calls.push(text);
					release = ok;
				}),
			''
		);
		d.note = 'mine';
		const blur = d.save();
		const close = d.close();
		release(true);
		expect(await blur).toBe(true);
		expect(await close).toBe(true);
		expect(calls).toEqual(['mine']);
	});

	it('takes a send that throws as one that failed', async () => {
		const d = noteDraft(async () => {
			throw new TypeError('Failed to fetch');
		}, '');
		d.note = 'mine';
		expect(await d.save()).toBe(false);
		expect(d.failed).toBe(true);
	});
});
