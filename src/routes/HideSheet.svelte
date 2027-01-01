<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { navigating } from '$app/state';
	import type { SubmitFunction } from '@sveltejs/kit';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { formSaves, saveKeys, stillShown, type SaveItem } from '$lib/saves.svelte';
	import type { PrivacyFacts } from '$lib/cache/privacy';

	/**
	 * HIDE on a part of a Work (W4; doc/WORKS.md, "The one
	 * rule"): a Work is hidden or shown whole, so hiding one of its series
	 * asks. HIDE ALL n hides the Work whole; TAKE OUT takes this series out
	 * first, and hides it on its own, so the rest stay a Work.
	 *
	 * A series in no Work never opens this: it keeps the plain HIDE, and the
	 * controls that offer a choice say so before the sheet.
	 */
	let {
		open,
		title,
		detail = '',
		ids,
		wholeCount,
		remainCount,
		works = 1,
		alone = 0,
		actionAll,
		actionPart,
		workMade = null,
		keptLine = '',
		onanswer,
		ondone,
		waits,
		onclose
	}: {
		open: boolean;
		title: string;
		detail?: string;
		/** The series being hidden, as the survey reads them: `name="id"` each. */
		ids: string[];
		/**
		 * How many series HIDE ALL n hides (the Work, whole). Absent where no
		 * honest number is known: the bulk bar's count of a Work is what the
		 * viewer may see (`workChoices`, visible parts only with reveal off), so
		 * its sheet names the whole Work, with no number.
		 */
		wholeCount?: number;
		/**
		 * How many stay behind in their Work after TAKE OUT. Absent for the
		 * same reason: the line then says what TAKE OUT does to the rest
		 * without counting it.
		 */
		remainCount?: number;
		/** How many Works the selection touches, for the words drawn without a number. */
		works?: number;
		/**
		 * How many selected series are in no Work (the bar's): `?/hideAll` hides
		 * them too, so the words drawn without a number name them. They are
		 * series the viewer sees, so counting them tells nothing hidden.
		 */
		alone?: number;
		/** The route actions: the whole Work, and the one series. */
		actionAll: string;
		actionPart: string;
		/**
		 * The Work's moment of making, when this sheet was drawn on one Work
		 * (the series screen): HIDE ALL n posts it as `made`, so a sheet drawn
		 * while the series was in another Work cannot hide whatever Work holds
		 * its id now. Null on the library's, where a selection can hold
		 * parts of several Works and `?/hideAll` writes by id.
		 */
		workMade?: number | null;
		/** What hiding takes off this phone, said first (doc/OFFLINE.md, "Kept on the phone"). */
		keptLine?: string;
		/** The action's own answer, for a page SvelteKit does not apply it to (`/search`). */
		onanswer?: (data: Record<string, unknown>) => void;
		ondone?: () => void;
		/**
		 * On the self-hosted app, a press that got no answer waits on the
		 * device (doc/OFFLINE.md, "Saves on it"): one `hide:<series>` item per
		 * series, each the one-series request to the same action, all or none
		 * (`formSaves`). The mount says what it knows: the address each is sent
		 * to, each series' facts at the press, and, through `pressed`, what the
		 * device and the screen do once it waits or went through. Left out, a
		 * press with no answer keeps its failure.
		 */
		waits?: {
			/** The action whole, as the outbox posts it from any screen (`?/hideWork` on its series). */
			address: (action: string) => string;
			facts: (id: string) => PrivacyFacts;
			/**
			 * Asked in the submit function, as the POST leaves: the mount takes
			 * what the press is about now ([ids], the series the sheet was drawn
			 * on, and whatever of its own the answer needs) and answers what to
			 * do with it when the answer comes. That can be ANSWER_MS later, with
			 * another series on a reused screen or another selection, so nothing
			 * in the answer may read the screen's state again for its target.
			 */
			pressed: (ids: string[]) => {
				/**
				 * It waits on the device: take the pressed series off it. [action]:
				 * which of the two was pressed (HIDE ALL n takes the Work, TAKE OUT
				 * the series alone). [shown]: whether the screen that pressed is
				 * still the one shown (`stillShown`): a screen left since must not
				 * be left again.
				 */
				queued: (action: string, shown: boolean) => void | Promise<void>;
				/**
				 * The workstation took it, on a success or a redirect: with reveal off
				 * HIDE ALL n and TAKE OUT answer a redirect to the library.
				 * What the device lets go of, whatever screen is shown.
				 */
				taken?: () => void;
			};
		};
		onclose: () => void;
	} = $props();

	/** One press's waiting items: [action]'s fields for each series alone. */
	function itemsOf(action: string, withMade: boolean): SaveItem[] {
		if (!waits) return [];
		return ids.map((id) => ({
			key: saveKeys.hide(Number(id)),
			url: waits.address(action),
			fields: (withMade && workMade !== null ? { id, made: String(workMade) } : { id }) as Record<
				string,
				string
			>,
			facts: waits.facts(id)
		}));
	}

	const after =
		(action: string, withMade: boolean): SubmitFunction =>
		({ controller }) => {
			// Taken at the press, as the facts are: what the sheet was drawn on.
			const items = itemsOf(action, withMade);
			const settle = waits
				? formSaves(
						items.map((i) => i.key),
						controller
					)
				: null;
			// What the answer acts on, taken now: the series pressed, not the
			// ones the screen or the selection shows when it comes.
			const press = waits?.pressed([...ids]);
			const shown = stillShown(navigating);
			return async ({ result, update }) => {
				if (settle && (await settle(result, items)) === 'queued') {
					// No `update`: it would apply the error page to a POST nobody answered.
					await press?.queued(action, shown());
					return;
				}
				// The device's part of an answer that went through, before the screen's
				// (it holds wherever the reader is): a success, or the redirect HIDE ALL n
				// and TAKE OUT answer with reveal off, as `hid` reads them.
				if (result.type === 'success' || result.type === 'redirect') press?.taken?.();
				// Answered after the reader left (up to ANSWER_MS late): nothing of this screen's runs.
				if (settle && !shown()) return;
				// One re-read per answer: a success hands the re-read to the
				// screen that opened the sheet (`ondone`), so `update` must not do
				// one too. A failure writes nothing, so only the stale branch below
				// re-reads -- and it does, because the Work this sheet was drawn on
				// has moved on. That includes a Work that ended in another
				// tab, now that `?/hideWork` answers `stale` for it too.
				await update({ invalidateAll: false });
				if (result.type === 'failure') {
					const data = result.data as Record<string, unknown> | undefined;
					if (data?.stale === true) {
						await invalidateAll();
						onclose();
						return;
					}
				}
				if (result.type === 'success') {
					onanswer?.((result.data ?? {}) as Record<string, unknown>);
					ondone?.();
				}
			};
		};
</script>

<Sheet {open} {onclose} label={m.library_hide_label()}>
	<div class="head sheet-head">
		<div class="h-title">
			<div class="t">{title}</div>
			{#if detail}<div class="s">{detail}</div>{/if}
		</div>
		<button type="button" class="cancel" onclick={onclose}>{m.chrome_cancel()}</button>
	</div>
	{#if keptLine}<p class="kept-line" data-hide-kept-line>{keptLine}</p>{/if}

	<form method="POST" action={actionAll} use:enhance={after(actionAll, true)} class="row">
		{#each ids as id (id)}<input type="hidden" name="id" value={id} />{/each}
		{#if workMade !== null}<input type="hidden" name="made" value={workMade} />{/if}
		<div class="lb">{m.library_hide_the_work()}</div>
		<div class="lk">
			<div class="a">
				{wholeCount !== undefined
					? m.library_hide_all_series({ n: num(wholeCount) })
					: `${works === 1 ? m.library_hide_every_part() : m.library_hide_every_part_n({ n: num(works) })}${alone > 0 ? m.library_hide_and_alone({ count: alone, n: num(alone) }) : ''}`}
			</div>
			<div class="b">{m.library_hide_whole()}</div>
		</div>
		<button type="submit" class="lc acc"
			>{wholeCount === undefined
				? m.library_hide_all()
				: m.library_hide_all_n({ n: num(wholeCount) })}</button
		>
	</form>

	<form method="POST" action={actionPart} use:enhance={after(actionPart, false)} class="row">
		{#each ids as id (id)}<input type="hidden" name="id" value={id} />{/each}
		<div class="lb">{m.library_hide_only_this()}</div>
		<div class="lk">
			<div class="a">{m.library_hide_take_out_line()}</div>
			<div class="b">
				{remainCount === undefined
					? m.library_hide_rest_stay()
					: m.library_hide_other_stay({ count: remainCount, n: num(remainCount) })}
			</div>
		</div>
		<button type="submit" class="lc">{m.library_hide_take_out()}</button>
	</form>
</Sheet>

<style>
	.kept-line {
		margin: 0;
		padding: 14px 24px;
		border-bottom: var(--hairline);
		font: 400 12px/1.5 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
	}
	.head {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		height: 64px;
		border-bottom: var(--hairline);
	}
	.h-title {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		padding: 0 24px;
	}
	.h-title .t {
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.h-title .s {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.cancel {
		padding: 0 24px;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.row {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
	}
	.lb {
		width: 120px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding-left: 24px;
		border-right: var(--hairline);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.lk {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		padding: 10px 14px;
	}
	.lk .a {
		font: 500 15px/1.3 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.lk .b {
		font: 400 13px/1.35 var(--font-mono);
		color: var(--text-2);
	}
	.lc {
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0 18px;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		cursor: pointer;
	}
	.lc.acc {
		background: var(--accent);
		color: var(--on-accent);
	}
	@media (max-width: 599px) {
		.lb {
			width: 84px;
			padding-left: 14px;
		}
		.lc {
			padding: 0 12px;
		}
	}
</style>
