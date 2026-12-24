<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { backLink, goBackTo } from '$lib/back';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import HelpSheet from '$lib/components/help/HelpSheet.svelte';
	import FileCell from '$lib/components/library-file/FileCell.svelte';
	import Pick from '$lib/components/library-file/Pick.svelte';
	import { browserOut, phoneOut, roomHere, saveDoorHere } from '$lib/components/library-file/out';
	import { LibrarySaving } from '$lib/components/library-file/saving.svelte';
	import {
		goesTo,
		keptHere,
		left,
		line,
		namedFor,
		picturesLine,
		series,
		size,
		when
	} from '$lib/components/library-file/words';
	import { num } from '$lib/i18n/format';
	import { fileBytes, rounded, textBytes } from '$lib/library-file/estimate';
	import { fileName } from '$lib/library-file/name';
	import { m } from '$lib/paraglide/messages';

	/**
	 * SAVE THIS LIBRARY (doc/LIBRARY-FILE.md, "The screen"; boards C2, C2b, C3,
	 * C3b, P1, P2 and T1). One screen whose states follow a save: before it, while
	 * the file is made, Android's sheet, saved, and not saved.
	 *
	 * **With reveal off nothing here changes with whether hidden series exist**:
	 * the server sends no count of them, so there is nothing to leave undrawn.
	 */
	let { data } = $props();
	const on = $derived(data.edition);
	/**
	 * The file goes through the app, and Android asks where: THIS PHONE's page, or
	 * a paired computer's page inside the app (`door`, the server read it from the
	 * app's user agent). Its words are the app's, not a browser's.
	 */
	const viaApp = $derived(on === 'local' || data.by === 'door');
	/** A SAVE can be pressed here. */
	const saves = $derived(data.by === 'here' || data.by === 'door');
	const saving = new LibrarySaving();
	const at = $derived(saving.state.at);

	// ---- the choices -----------------------------------------------------------------
	/** Hidden series go in unless left out, while reveal shows there are any. */
	let leaveOut = $state(false);
	const all = $derived(data.all !== null && !leaveOut);
	/** Every number on the screen is of the file the choices make. */
	const holds = $derived(all ? data.all! : data.shown);
	/** Null until the person chooses: on, unless there is no room for them. */
	let picked = $state<boolean | null>(null);
	let locked = $state(false);
	let word = $state('');
	let again = $state('');
	/** Chosen covers are asked about too: they go in, or stay out, with the rest. */
	const some = $derived(holds.pictures.pages + holds.pictures.clips + holds.pictures.covers > 0);

	/** What the room is here, where anybody says. `times`: a phone holds the file twice for a moment. */
	let room = $state<{ free: number; times: number } | null>(null);
	let model = $state<string | null>(null);
	onMount(() => {
		void roomHere().then((r) => {
			model = r.model;
			room = r.free === null ? null : r;
		});
		return () => saving.cancel();
	});
	const tooBig = $derived(
		some && room !== null && fileBytes(holds, true) * room.times > room.free ? room : null
	);
	const pictures = $derived(some && (picked ?? tooBig === null));
	const about = $derived(size(rounded(fileBytes(holds, pictures))));
	const name = $derived(on === 'local' && model ? fileName(model, new Date()) : data.name);
	const wordsMatch = $derived(word !== '' && word === again);
	const ready = $derived(!locked || wordsMatch);

	// Leaving stops it as it begins: the next screen can be seconds away in a tab,
	// and this one stays drawn, and working, until that has loaded.
	beforeNavigate((nav) => {
		if (nav.to && nav.to.route.id !== nav.from?.route.id) saving.cancel();
	});

	// ---- saving ------------------------------------------------------------------------
	function save(withPictures = pictures) {
		if (!ready || saving.busy) return;
		// The app's door wherever there is one, whatever the edition; a browser's own downloads otherwise.
		const app = saveDoorHere();
		const choices = {
			pictures: withPictures,
			hidden: all,
			password: locked ? word : null,
			about: { text: textBytes(holds), pictures: holds.pictures.bytes },
			model
		};
		word = '';
		again = '';
		void saving.start(choices, app ? phoneOut(app) : browserOut());
	}
	function withoutPictures() {
		picked = false;
		// A locked file needs its password typed again: none was kept.
		if (locked) saving.again();
		else save(false);
	}
	function tryAgain() {
		if (locked) saving.again();
		else save();
	}
	function cancel() {
		saving.cancel();
	}

	/** Saved with hidden series in it, and reveal is off since: its numbers are of what doesn't show. */
	const tells = $derived(!('all' in saving.state) || !saving.state.all || data.reveal);

	// A press replaces what had the focus, so the focus goes to the state's own
	// title, never to its first button: a held Enter would press that too.
	let title = $state<HTMLElement>();
	let drawn = untrack(() => at);
	$effect(() => {
		if (at === drawn) return;
		drawn = at;
		void tick().then(() => {
			title?.focus({ preventScroll: true });
			scrollTo({ top: 0 });
		});
	});
	const said = $derived(
		at === 'making'
			? m.save_making_head()
			: at === 'sheet'
				? m.save_sheet_head()
				: at === 'saved'
					? m.save_saved_head()
					: at === 'not'
						? m.save_not_saved()
						: ''
	);
	/** What is left of the file, and, where an earlier file is gone, that the library itself is not. */
	const noFile = $derived(
		line(
			saving.state.at === 'not' && saving.state.left ? m.save_file_left() : m.save_no_file_left(),
			saving.state.at === 'not' && saving.state.gone && m.save_library_as_it_was()
		)
	);
	let helping = $state(false);
	const n = (i: number) => String(i).padStart(2, '0');
</script>

<svelte:head><title>{m.save_title()}</title></svelte:head>
<svelte:window onpagehide={() => saving.cancel()} />

<div class="save" class:pinned={at === 'before' && saves}>
	<TopBar label={m.save_title()}>
		{#snippet left()}
			<a class="back" href={resolve('/settings')} use:backLink={{ back: m.name_back() }}
				><span class="arrow">←</span><span class="word" data-back-word>{m.name_settings()}</span></a
			>
		{/snippet}
		{#snippet middle()}
			<div class="title">
				<div class="t">{m.save_title()}</div>
				<div class="s wide-only">{m.save_sub()}</div>
				<div class="s phone-only">{m.save_sub_short()}</div>
			</div>
		{/snippet}
	</TopBar>
	<div class="sr" role="status">{said}</div>

	{#if !saves}
		<section class="pg">
			<h1>{data.by === 'tv' ? m.save_tv_name() : m.save_app_name()}</h1>
			<div class="note">{data.by === 'tv' ? m.save_tv_meta() : m.save_app_meta()}</div>
		</section>
	{:else if saving.state.at === 'before'}
		<section class="pg" aria-label={m.save_goes_in()}>
			<div class="lab first">
				<span
					>01 — <span class="wide-only">{m.save_goes_in()}</span><span class="phone-only"
						>{m.save_goes_in_short()}</span
					></span
				><span class="r">{m.save_row_about({ size: about })}</span>
			</div>
			<h1 bind:this={title} tabindex="-1">
				{m.save_head({ count: holds.series, n: num(holds.series) })}
			</h1>
			<div class="nums">
				<div><b>{num(holds.series)}</b><span>{m.save_n_series()}</span></div>
				<div>
					<b>{num(holds.chaptersRead)}</b><span class="wide-only">{m.save_n_read_long()}</span><span
						class="phone-only">{m.save_n_read()}</span
					>
				</div>
				<div><b>{num(holds.shelves)}</b><span>{m.save_n_shelves()}</span></div>
				<div><b>{num(holds.highlights)}</b><span>{m.save_n_highlights()}</span></div>
			</div>
			<div class="holds">
				<div>
					<div class="h in">{m.save_in()}</div>
					<ul>
						<li>{m.save_in_1()}</li>
						<li>{m.save_in_2()}</li>
						<li>{m.save_in_3()}</li>
						<li>{m.save_in_4()}</li>
						<li>{m.save_in_5()}</li>
						<li>{m.save_in_6()}</li>
						<li>{m.save_in_7()}</li>
					</ul>
				</div>
				<div>
					<div class="h">{m.save_never()}</div>
					<ul>
						<li>{m.save_never_1()}</li>
						<li>{m.save_never_4()}</li>
						<li>{m.save_never_2()}</li>
						<li>{m.save_never_3()}</li>
					</ul>
					<div class="f">{m.save_never_foot()}</div>
				</div>
				<div>
					<div class="h">{m.save_not()}</div>
					<ul>
						<li>{m.save_not_1()}</li>
						{#if data.kept > 0}<li>{keptHere(on, data.kept)}</li>{/if}
					</ul>
					<div class="f">{m.save_not_foot()}</div>
				</div>
			</div>
			<div class="note under">
				{m.save_rule()} ·
				<button
					type="button"
					class="how"
					aria-label={m.save_how_label()}
					aria-expanded={helping}
					onclick={() => (helping = true)}>{m.save_how()}</button
				>
			</div>

			<div class="lab">
				<span>02 — {m.save_choices()}</span><span class="r"
					>{m.save_choices_on({ n: num(Number(pictures) + Number(locked)) })}</span
				>
			</div>
			<div class="blk">
				{#if some}
					<Pick
						as="switch"
						name={m.save_pictures()}
						meta={tooBig && !pictures
							? m.save_no_room({
									size: size(holds.pictures.bytes),
									free: size(tooBig.free)
								})
							: picturesLine(holds.pictures)}
						on={pictures}
						onpress={() => (picked = !pictures)}
					/>
				{/if}
				<Pick
					as="switch"
					name={m.save_lock()}
					meta={all
						? m.save_lock_meta_hidden({ count: holds.hidden, n: num(holds.hidden) })
						: m.save_lock_meta()}
					on={locked}
					onpress={() => {
						locked = !locked;
						word = '';
						again = '';
					}}
				/>
				{#if locked}
					<form
						id="save-words"
						class="words"
						onsubmit={(e) => {
							e.preventDefault();
							save();
						}}
					>
						<label
							><span>{m.save_password()}</span><input
								type="password"
								autocomplete="new-password"
								maxlength="1000"
								bind:value={word}
							/></label
						>
						<label
							><span>{m.save_password_again()}</span><input
								type="password"
								autocomplete="new-password"
								maxlength="1000"
								aria-invalid={again !== '' && word !== again}
								bind:value={again}
							/></label
						>
					</form>
				{/if}
			</div>
			{#if locked}
				<div class="note under" class:wrong={again !== '' && word !== again} role="status">
					{again !== '' && word !== again ? m.save_password_differ() : m.save_password_note()}
				</div>
			{/if}

			{#if data.all}
				<div class="lab">
					<span class="rv"
						>03 — {m.save_hidden({ count: data.all.hidden, n: num(data.all.hidden) })}</span
					><span class="r"
						><span class="wide-only">{m.save_hidden_why()}</span><span class="phone-only"
							>{m.save_hidden_why_short()}</span
						></span
					>
				</div>
				<div
					class="blk"
					role="radiogroup"
					aria-label={m.save_hidden({ count: data.all.hidden, n: num(data.all.hidden) })}
				>
					<Pick
						as="radio"
						name={m.save_hidden_in()}
						meta={m.save_hidden_in_meta()}
						on={!leaveOut}
						onpress={() => (leaveOut = false)}
					/>
					<Pick
						as="radio"
						name={m.save_hidden_out()}
						meta={m.save_hidden_out_meta()}
						on={leaveOut}
						onpress={() => (leaveOut = true)}
					/>
				</div>
			{/if}

			<div class="lab">
				<span>{n(data.all ? 4 : 3)} — {m.save_file()}</span><span class="r wide-only"
					>{namedFor(on)}</span
				>
			</div>
			<FileCell {name} meta={line(goesTo(on, data.by), m.save_row_about({ size: about }))} />
		</section>
		<div class="confirm">
			<div class="sum">
				<div class="a">
					{line(
						series(holds.series),
						m.save_sum_shelves({ count: holds.shelves, n: num(holds.shelves) }),
						m.save_sum_highlights({ count: holds.highlights, n: num(holds.highlights) }),
						all && m.save_sum_hidden({ count: holds.hidden, n: num(holds.hidden) })
					)}
				</div>
				<div class="b">{m.save_row_about({ size: about })}</div>
			</div>
			<button type="button" class="c" onclick={() => goBackTo(resolve('/settings'))}
				>{m.save_cancel()}</button
			>
			<!-- With the lock on it sends the passwords' own form, so Enter in either does too. -->
			<button
				type={locked ? 'submit' : 'button'}
				form={locked ? 'save-words' : undefined}
				class="c go"
				disabled={!ready}
				onclick={() => !locked && save()}
				><span class="wide-only">{m.save_go()}</span><span class="phone-only"
					>{m.save_go_short()}</span
				></button
			>
		</div>
	{:else if saving.state.at === 'making'}
		{@const s = saving.state}
		<section class="pg" aria-busy="true">
			<div class="lab first">
				<span>00 — {m.save_making()}</span><span class="r wide-only"
					>{viaApp ? m.save_making_stay_app() : m.save_making_stay()}</span
				>
			</div>
			<h1 bind:this={title} tabindex="-1">{m.save_making_head()}</h1>
			<div
				class="prog"
				role="progressbar"
				aria-label={m.save_making()}
				aria-valuemin="0"
				aria-valuemax="100"
				aria-valuenow={Math.round(s.share * 100)}
			>
				<i style:width="{s.share * 100}%"></i>
			</div>
			<div class="far">
				<div class="note ink">
					{line(
						tells &&
							s.progress &&
							m.save_making_series({ n: num(s.progress.series), of: num(s.progress.of) }),
						tells && s.bytes > 0 && m.save_making_size({ size: size(s.bytes) })
					)}
				</div>
				<div class="note">{s.leftMs === null ? '' : left(s.leftMs)}</div>
			</div>
			<div class="note phone-only under">
				{viaApp ? m.save_making_stay_app() : m.save_making_stay()}
			</div>
			<div class="blk stop">
				<div class="note">{m.save_making_note()}</div>
				<button type="button" onclick={cancel}>{m.save_cancel()}</button>
			</div>
		</section>
	{:else if saving.state.at === 'sheet'}
		<section class="pg">
			<div class="lab first">
				<span>00 — {m.save_made()}</span><span class="r"
					>{tells ? size(saving.state.bytes) : ''}</span
				>
			</div>
			<h1 bind:this={title} tabindex="-1">{m.save_sheet_head()}</h1>
			<p class="prose">{m.save_sheet_body()}</p>
			<div class="note under">{m.save_sheet_note()}</div>
		</section>
	{:else if saving.state.at === 'saved'}
		{@const s = saving.state}
		<section class="pg">
			<div class="lab first">
				<span>00 — {m.save_saved()}</span><span class="r">{when(s.when, true)}</span>
			</div>
			<h1 bind:this={title} tabindex="-1">{m.save_saved_head()}</h1>
			<div class="gap"></div>
			<FileCell
				name={s.name}
				meta={line(
					s.place && (viaApp ? m.save_saved_app_downloads() : m.save_saved_downloads()),
					tells && size(s.bytes),
					tells && s.series !== null && series(s.series)
				) || m.save_saved()}
			/>
			{#if s.missing > 0 && tells}
				<div class="note under">
					{m.save_saved_missing({ count: s.missing, n: num(s.missing) })}
				</div>
			{/if}
			<p class="prose">
				{m.save_saved_body_a()} <b>{m.save_saved_open()}</b>
				{m.save_saved_body_b()} <b>{m.name_get_started()}</b>
				{m.save_saved_body_c()}
			</p>
			<div class="acts">
				<a class="btn" href={resolve('/settings')} use:backLink>{m.save_back_settings()}</a>
				<button type="button" class="btn" onclick={() => saving.again()}>{m.save_again()}</button>
			</div>
		</section>
	{:else if saving.state.at === 'not'}
		{@const s = saving.state}
		{@const lighter = s.why === 'full' && s.pictures}
		<section class="pg">
			<div class="lab first">
				<span>00 — {m.save_not_saved()}</span><span class="r"
					>{s.gone ? m.save_earlier_gone() : m.save_nothing_changed()}</span
				>
			</div>
			<div class="fail" role="group" bind:this={title} tabindex="-1">
				{#if s.why === 'closed'}
					<div class="a">{m.save_closed_a()}</div>
					<div class="b">{m.save_closed_b()}</div>
				{:else if s.why === 'full'}
					<div class="a">{viaApp ? m.save_full_app() : m.save_full_tab()}</div>
					<div class="b">
						{line(
							tells &&
								m.save_full_needs({
									size: size(rounded(fileBytes(holds, s.pictures) * (room?.times ?? 1)))
								}),
							s.free !== null && m.save_full_free({ free: size(s.free) }),
							noFile
						)}
					</div>
					<div class="c">
						{lighter && tells
							? m.save_full_do_without({ size: size(rounded(textBytes(holds))) })
							: m.save_full_do()}
					</div>
				{:else if s.why === 'nobody'}
					<div class="a">{m.save_nobody_a()}</div>
					<div class="b">{noFile}</div>
					<div class="c">{m.save_nobody_do()}</div>
				{:else}
					<div class="a">{viaApp ? m.save_app_failed_a() : m.save_failed_a()}</div>
					<div class="b">{noFile}</div>
					<div class="c">{viaApp ? m.save_app_failed_do() : m.save_failed_do()}</div>
				{/if}
			</div>
			<div class="acts">
				{#if lighter}
					<button type="button" class="btn primary" onclick={withoutPictures}
						>{m.save_without({ size: size(rounded(textBytes(holds))) })}</button
					>
				{/if}
				{#if s.why === 'closed'}
					<button type="button" class="btn" onclick={() => saving.again()}>{m.save_back()}</button>
					<button type="button" class="btn primary" onclick={tryAgain}>{m.save_again()} →</button>
				{:else}
					<button type="button" class="btn" onclick={tryAgain}>{m.save_try_again()}</button>
				{/if}
			</div>
		</section>
	{/if}
</div>

{#if helping}
	<HelpSheet open onclose={() => (helping = false)} topic="backups" part="library-file" />
{/if}

<style>
	/* The boards' own measurements, transcribed (sv.css): not a spacing scale. */
	.save {
		display: flex;
		flex-direction: column;
		min-height: calc(100dvh - var(--banner-h, 0px));
		/* A failed save's stack keeps its own room under the footer that ends the
		   page (doc/WAITING.md, "The stack covers nothing"). */
		padding-bottom: var(--save-band-h, 0px);
		background: var(--surface-page);
		color: var(--text-1);
	}
	.back {
		gap: 12px;
		padding: 0 24px;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		text-decoration: none;
		white-space: nowrap;
	}
	.arrow {
		font-size: 17px;
	}
	.save .title {
		flex: 1;
		min-width: 0;
		flex-direction: column;
		align-items: stretch;
		justify-content: center;
		gap: 3px;
		padding: 0 20px;
	}
	.t {
		font: 500 14px var(--font-mono);
	}
	.s {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.phone-only {
		display: none;
	}
	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: -1px;
		padding: 0;
		border: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	.pg {
		box-sizing: border-box;
		width: 100%;
		max-width: 1040px;
		display: flex;
		flex-direction: column;
		padding: 40px 64px 48px;
	}
	h1 {
		margin: 0;
		font: 500 34px/1.2 var(--font-sans);
	}
	.lab {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 12px;
		padding: 36px 0 12px;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.lab.first {
		padding-top: 0;
	}
	.lab .r {
		text-align: right;
	}
	.rv {
		color: var(--reveal);
	}
	.note {
		font: 400 12px/1.5 var(--font-mono);
		color: var(--text-2);
	}
	.note.under {
		margin-top: 10px;
	}
	.note.ink,
	.note.wrong {
		color: var(--text-1);
	}
	.how {
		padding: 0;
		border: 0;
		background: none;
		color: var(--text-1);
		font: inherit;
		text-decoration: underline;
		text-underline-offset: 3px;
		cursor: pointer;
	}
	.nums {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 1px;
		margin-top: 24px;
		border: var(--hairline);
		background: var(--line-1);
	}
	.nums > div {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 18px 20px 20px;
		background: var(--surface-page);
	}
	.nums b {
		font: 500 32px/1 var(--font-mono);
	}
	.nums span {
		font: 500 12px/1.3 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.holds {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 1px;
		margin-top: 16px;
		border: var(--hairline);
		background: var(--line-1);
	}
	.holds > div {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 18px 20px 20px;
		background: var(--surface-page);
	}
	.holds .h {
		font: 500 12px/1.3 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.holds .h.in {
		color: var(--text-1);
	}
	.holds ul {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.holds li {
		font: 400 15px/1.4 var(--font-sans);
		color: var(--text-prose);
		overflow-wrap: anywhere;
	}
	.holds li::before {
		content: '· ';
		color: var(--text-2);
	}
	.holds .f {
		margin-top: auto;
		padding-top: 6px;
		font: 400 12px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	.blk {
		display: flex;
		flex-direction: column;
		border: var(--hairline);
	}
	.blk > :global(* + *) {
		border-top: var(--hairline);
	}
	.words {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 16px;
		padding: 16px 20px 20px;
	}
	.words label {
		display: flex;
		flex-direction: column;
		gap: 8px;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.words input {
		box-sizing: border-box;
		width: 100%;
		height: 48px;
		padding: 0 14px;
		border: 1px solid var(--line-2);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 400 15px var(--font-mono);
		letter-spacing: 0.2em;
	}
	.words input:focus {
		border-color: var(--text-1);
	}
	/* Over the rows that scroll under it: without a place of its own a positioned
	   row would take its press. On a failed save's stack, not under it. */
	.confirm {
		position: sticky;
		bottom: var(--save-band-h, 0px);
		z-index: 7;
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		min-height: 72px;
		margin-top: auto;
		border-top: var(--rule-strong);
		background: var(--surface-page);
	}
	.sum {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 8px 24px;
	}
	.sum .a {
		font: 500 14px/1.3 var(--font-mono);
	}
	.sum .b {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.confirm .c {
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0 28px;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		cursor: pointer;
	}
	.confirm .go {
		border-left: 0;
		background: var(--accent);
		color: var(--on-accent);
	}
	.confirm .go:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.prog {
		height: 4px;
		margin-top: 22px;
		background: var(--line-2);
	}
	.prog i {
		display: block;
		height: 4px;
		background: var(--accent);
	}
	.far {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		min-height: 18px;
		margin-top: 12px;
	}
	.far > :last-child {
		text-align: right;
	}
	.stop {
		flex-direction: row;
		align-items: stretch;
		min-height: 56px;
		margin-top: 22px;
	}
	.stop .note {
		flex: 1;
		min-width: 0;
		align-self: center;
		padding: 12px 20px;
		font-size: 13px;
	}
	.stop > button {
		min-width: 120px;
		padding: 0 22px;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: none;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		cursor: pointer;
	}
	.gap {
		height: 22px;
	}
	.prose {
		max-width: 680px;
		margin: 18px 0 0;
		font: 400 16px/1.55 var(--font-sans);
		color: var(--text-prose);
		text-wrap: pretty;
	}
	.prose b {
		font-weight: 500;
		color: var(--text-1);
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
		margin-top: 20px;
	}
	.btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: 48px;
		padding: 0 20px;
		border: 1px solid var(--line-2);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		text-decoration: none;
		cursor: pointer;
	}
	.btn.primary {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--on-accent);
	}
	.fail {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 16px 20px;
		border: var(--hairline);
		box-shadow: inset 3px 0 0 var(--text-1);
	}
	.fail .a {
		font: 500 14px/1.35 var(--font-mono);
	}
	.fail .b {
		font: 400 13px/1.5 var(--font-mono);
		color: var(--text-2);
	}
	.fail .c {
		font: 500 13px/1.5 var(--font-mono);
	}
	@media (max-width: 1023px) {
		.pg {
			max-width: none;
			padding: 32px 24px 40px;
		}
	}
	@media (max-width: 599px) {
		.wide-only {
			display: none;
		}
		.phone-only {
			display: inline;
		}
		.s.phone-only,
		.note.phone-only {
			display: block;
		}
		.back {
			padding: 0 14px;
		}
		.word {
			display: none;
		}
		.save .title {
			padding: 0 12px;
		}
		.pg {
			padding: 20px 16px 28px;
		}
		h1 {
			font-size: 24px;
		}
		.lab {
			padding: 26px 0 10px;
			font-size: 12px;
		}
		.nums {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			margin-top: 18px;
		}
		.nums > div {
			padding: 14px 14px 16px;
		}
		.nums b {
			font-size: 24px;
		}
		.holds {
			grid-template-columns: minmax(0, 1fr);
			margin-top: 14px;
		}
		.holds li {
			font-size: 14px;
		}
		.words {
			grid-template-columns: minmax(0, 1fr);
			padding: 12px;
		}
		.sum {
			display: none;
		}
		.confirm {
			min-height: 56px;
		}
		.confirm .c {
			flex: 1;
			padding: 0 12px;
			font-size: 13px;
		}
		.stop {
			flex-direction: column;
		}
		.stop > button {
			min-height: 48px;
			border-left: 0;
			border-top: var(--hairline);
		}
		.prose {
			font-size: 15px;
		}
		.acts .btn {
			flex: 1 1 auto;
		}
	}
</style>
