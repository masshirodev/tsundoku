import type { Edition } from '../library/start.ts';
import type { Copy } from '../library/dupes.ts';
import type { RowReason } from '../library/dupes-many.ts';
import { dayKey } from '../library/history.ts';
import { num } from '../i18n/format.ts';
import { getLocale } from '../paraglide/runtime.js';
import { m } from '../paraglide/messages.js';

/**
 * What the duplicates list says (doc/DUPLICATE-BOOKS.md, "Many at once"). What
 * happens to a copy's files differs by edition, as `toTrash` in words.ts: moved to
 * the trash folder, taken off the library's list, or erased from the device.
 */
const by = (on: Edition, self: () => string, web: () => string, local: () => string): string =>
	on === 'self' ? self() : on === 'web' ? web() : local();

/** Decimal, as the library's own bands count: "4.3 GB", "120 MB". */
export function sizeSaid(bytes: number): string {
	const [n, unit] = bytes >= 1e9 ? [bytes / 1e9, 'GB'] : [Math.ceil(bytes / 1e6), 'MB'];
	return `${n.toLocaleString(getLocale(), { maximumFractionDigits: 1 })} ${unit}`;
}

const RULE: Record<1 | 2 | 3 | 4 | 5, () => string> = {
	1: m.many_more_pages,
	2: m.many_sharper,
	3: m.many_more_pages,
	4: m.many_yours_rule,
	5: m.many_first
};

/** Why a copy stays: its head, and the fact under it. */
export function reasonSaid(r: RowReason): { head: string; detail: string | null } {
	if (r.by === 'choose') return { head: m.many_choose(), detail: m.many_none_wins() };
	if (r.by === 'yours')
		return {
			head: m.many_your_pick(),
			detail: r.rule ? m.many_picked_other({ rule: RULE[r.rule]() }) : null
		};
	const px = (c: Copy) => `${c.width} × ${c.height}`;
	const detail = r.sizes
		? m.many_over({
				size: px(r.sizes.stays),
				others: r.sizes.goes.map(px).join(` ${m.many_and()} `)
			})
		: r.missing
			? m.many_missing({ pages: r.missing })
			: r.added
				? dayKey(new Date(r.added))
				: null;
	return { head: RULE[r.rule!](), detail };
}

export const copiesGo = (n: number) => m.many_copies_go({ count: n, n: num(n) });
/** What the space is called on the sheet: in the trash it isn't free yet. */
export const spaceGoes = (on: Edition) =>
	on === 'self' ? m.many_space_trash() : m.many_space_back();
export const thenGo = (on: Edition) => by(on, m.many_then_self, m.many_then_web, m.many_then_local);
export const goNow = (on: Edition) => by(on, m.many_now_self, m.many_now_web, m.many_now_local);
export const going = (on: Edition) => by(on, m.many_run_self, m.many_run_web, m.many_run_local);
export function wentSaid(on: Edition, n: number): string {
	const said = { count: n, n: num(n) };
	return by(
		on,
		() => m.many_done_self(said),
		() => m.many_done_web(said),
		() => m.many_done_local(said)
	);
}
export const spaceSaid = (on: Edition, bytes: number) =>
	on === 'self'
		? m.many_in_trash({ size: sizeSaid(bytes) })
		: m.many_freed({ size: sizeSaid(bytes) });
