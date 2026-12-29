<script lang="ts">
	import { editionHere } from '$lib/web/room';
	import { SERVER_OUT, noDictionary } from '$lib/web/words';
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { offline } from '$lib/offline.svelte';
	import { firstWord, type Placement } from '$lib/languages/panel';
	import { langWord } from '$lib/library/ranobe';
	import { num } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import { queueLookup, type LookupBody } from '$lib/languages/lookups';
	import type { Pack } from '$lib/languages';
	import type { Entry, Token } from '$lib/languages/types';

	/**
	 * The lookup panel, shared by the image reader (a text block) and the text
	 * reader (a paragraph).
	 *
	 * The text is split into words on this device by the series' **pack**, set
	 * horizontally with whatever ruby that language has (none, in English), so
	 * the words are wide tap targets in reading order. The selected word is
	 * inverted. Its meanings come from the pack's dictionary on the
	 * workstation, in one normalised entry shape: this component never asks
	 * which language answered, and every entry ends with its source and licence
	 * (Main 104). Every word looked up in a pack with mining is logged for it,
	 * except in incognito, and on this device while offline, to send later. A
	 * pack without mining (English) logs nothing, and the footer says so.
	 */
	let {
		pack,
		text,
		context,
		placement,
		incognito,
		seriesId,
		entryId,
		place,
		start = null,
		onclose,
		onnottext,
		other = null,
		onfoot,
		canKeep = false
	}: {
		/** The language's pack: the words, the face, the dictionary's query. */
		pack: Pack;
		/** The block's or paragraph's text. */
		text: string;
		/** "P. 14 · BLOCK 1", "CH. 212 · ¶ 1" */
		context: string;
		placement: Placement;
		incognito: boolean;
		seriesId: number;
		entryId: number | null;
		/** Where, for the log: "P. 14", "¶ 1". */
		place: string;
		/** The character tapped, in the text reader: its word opens selected. */
		start?: number | null;
		onclose: () => void;
		/** Image reader only: the block isn't text. */
		onnottext?: () => void;
		/** A folded book: "EN P. 13 →", the same page in its other language. */
		other?: { label: string; go: () => void } | null;
		/**
		 * The text reader's foot: HIGHLIGHT and NOTE keep the word
		 * selected, SELECT MORE turns it into a selection. The offsets are in the
		 * paragraph's text, `text`. Absent everywhere else: the image reader has
		 * no words to mark.
		 */
		onfoot?: (what: 'highlight' | 'note' | 'more', from: number, to: number) => void;
		/** HIGHLIGHT and NOTE are offered; incognito and a browsing record keep none. */
		canKeep?: boolean;
	} = $props();

	let tokens = $state<Token[] | null>(null);
	let failed = $state(false);
	let selected = $state(0);
	let entries = $state<Entry[] | null>(null);
	/** The pack's dictionary isn't here at all: nobody was asked (`/api/define`). */
	let absent = $state(false);
	let counts = $state<{ nth: number; session: number } | null>(null);
	let loggedHere = $state(false);

	$effect(() => {
		const t = text;
		const at = start;
		const p = pack;
		tokens = null;
		failed = false;
		p.segment(t)
			.then((tk) => {
				tokens = tk;
				selected = at === null ? firstWord(tk) : wordAt(tk, at);
			})
			.catch(() => (failed = true));
	});

	/** The word holding character `at`, or the first word. */
	function wordAt(tk: Token[], at: number): number {
		let pos = 0;
		for (let i = 0; i < tk.length; i++) {
			pos += tk[i].surface.length;
			if (at < pos) return tk[i].lookupable ? i : firstWord(tk);
		}
		return firstWord(tk);
	}

	const token = $derived(tokens?.[selected] ?? null);

	/** The selected word, in `text`: where it starts and where it ends. */
	function selectedRange(): { from: number; to: number } | null {
		if (!tokens || !token) return null;
		let from = 0;
		for (let i = 0; i < selected; i++) from += tokens[i].surface.length;
		return { from, to: from + token.surface.length };
	}
	function foot(what: 'highlight' | 'note' | 'more') {
		const r = selectedRange();
		if (r) onfoot?.(what, r.from, r.to);
	}

	// A word selected is logged once. The log reads the server's state when it
	// sends (online it POSTs, out it queues), but must not follow it: the server
	// going out and coming back with the panel open would log the word again.
	$effect(() => {
		const t = token;
		const quiet = incognito;
		const p = pack;
		if (!t || !t.lookupable) return;
		counts = null;
		loggedHere = false;
		if (quiet) return;
		let gone = false;
		untrack(() => void log(t, p, () => gone));
		return () => {
			gone = true;
		};
	});

	// And its meanings, asked again when the server comes back.
	$effect(() => {
		const t = token;
		if (!t || !t.lookupable) return;
		entries = null;
		absent = false;
		if (offline.serverOut) return;
		let gone = false;
		const range = untrack(selectedRange);
		// The text after the word, so the dictionary can complete a phrase
		// ("give up" for a tap on "give"); each pack asks for what it needs.
		const after = range ? text.slice(range.to) : '';
		const q = pack.query(t, after.slice(0, 80));
		q.set('pack', pack.id);
		void fetch(`${resolve('/api/define')}?${q}`)
			.then((r) => (r.ok ? (r.json() as Promise<{ entries: Entry[]; available?: boolean }>) : null))
			.then((r) => {
				if (gone) return;
				entries = r?.entries ?? [];
				absent = r?.available === false;
			})
			.catch(() => undefined);
		return () => {
			gone = true;
		};
	});

	async function log(t: Token, pack: Pack, gone: () => boolean) {
		// Nothing to mine, so nothing to log or to queue: the workstation would
		// refuse it anyway, and a word with no meaning cannot become a card.
		if (!pack.mining) return;
		const body: LookupBody = {
			pack: pack.id,
			seriesId,
			entryId,
			place,
			lemma: t.lemma,
			surface: t.surface,
			reading: t.reading,
			pos: t.pos,
			sentence: text,
			at: Date.now()
		};
		if (offline.serverOut) {
			queueLookup(body);
			if (!gone()) loggedHere = true;
			return;
		}
		try {
			const r = await fetch(resolve('/api/lookups'), {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body)
			});
			const j = r.ok ? ((await r.json()) as { nth: number; session: number }) : null;
			if (!gone() && j) counts = { nth: j.nth, session: j.session };
		} catch {
			queueLookup(body);
			if (!gone()) loggedHere = true;
		}
	}

	/** What is said when there is no dictionary; null on the self-hosted app. */
	const missing = $derived(noDictionary(editionHere(), pack.dictionary));
	const head = $derived(entries?.[0] ?? null);
	const shown = $derived((entries ?? []).slice(0, 3));
	/** The form met and the one answered: "gave ← give", "描いた ← 描く". */
	const inflection = $derived(
		token ? pack.inflection(token.surface, token.lemma, head?.headword ?? null) : ''
	);
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape') onclose();
	}}
/>

<!-- `data-lookup` is how the text reader's pointerdown knows a press is the panel's: the label is in the reader's language. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<section
	class="panel {placement.kind}"
	class:left={placement.kind === 'side' && placement.side === 'left'}
	aria-label={m.lookup_label()}
	data-lookup
	onpointerdown={(e) => e.stopPropagation()}
	onpointerup={(e) => e.stopPropagation()}
	onclick={(e) => e.stopPropagation()}
>
	<div class="head">
		<span class="ctx">{m.lookup_head({ context })}</span>
		{#if other}
			<!-- A folded book (doc/EDITIONS.md): the same page in its other language. -->
			<button type="button" class="cell" onclick={other.go}>{other.label}</button>
		{/if}
		{#if onnottext}
			<button type="button" class="cell" onclick={onnottext}>{m.lookup_not_text()}</button>
		{/if}
		<button type="button" class="cell x" aria-label={m.lookup_close_label()} onclick={onclose}
			>✕</button
		>
	</div>

	<div
		class="words"
		lang={pack.lang}
		style="--words-family: {pack.words.family}; --words-size: {pack.words.size}"
	>
		{#if tokens}
			{#each tokens as t, i (i)}
				{#if t.lookupable}
					<button
						type="button"
						class="w"
						class:on={i === selected}
						aria-pressed={i === selected}
						onclick={() => (selected = i)}
					>
						{#each t.segments as sg, k (k)}
							{#if sg.ruby}<ruby>{sg.text}<rt>{sg.ruby}</rt></ruby>{:else}<span>{sg.text}</span
								>{/if}
						{/each}
						{#if t.segments.length === 0}{t.surface}{/if}
					</button>
				{:else}
					<span class="w p">{t.surface}</span>
				{/if}
			{/each}
		{:else if failed}
			<span class="note">{m.lookup_words_failed()}</span>
		{:else}
			<span class="note">{m.lookup_reading_words()}</span>
		{/if}
	</div>

	<div class="entry">
		{#if token && token.lookupable}
			<div class="hw">
				<span class="lemma" lang={pack.lang}>{head?.headword ?? token.lemma}</span>
				{#if head?.reading}<span class="readings" lang={pack.lang}>{head.reading}</span>{/if}
				{#if head?.common}<span class="common">{m.lookup_common()}</span>{/if}
			</div>
			{#if inflection}
				<div class="infl" lang={pack.lang}>{inflection}</div>
			{/if}
			{#if offline.serverOut}
				<div class="offline">
					<div class="ot">{m.lookup_no_meanings_offline()}</div>
					<p>
						{SERVER_OUT.meanings(pack.dictionary)}
					</p>
				</div>
			{:else if absent && missing}
				<div class="offline">
					<div class="ot">{missing.title}</div>
					<p>{missing.body}</p>
				</div>
			{:else if entries && shown.length === 0}
				<div class="offline"><div class="ot">{m.lookup_not_in_dictionary()}</div></div>
			{:else}
				{#each shown as e, n (n)}
					<div class="sense-block">
						<div class="n">{n + 1}</div>
						<div class="senses">
							<div class="pos">{pack.posLabel(e.senses[0]?.pos ?? [])}</div>
							{#each e.senses.slice(0, 4) as s, k (k)}
								<div class="sense">
									<span class="sn">{k + 1}</span><span
										>{s.glosses.map((g) => g.text).join('; ')}</span
									>
								</div>
							{/each}
						</div>
					</div>
				{/each}
				{#if head?.source}
					<!-- The source line ends every entry: CC BY-SA asks for the attribution. -->
					<div class="source">
						<span>{head.source.name.toUpperCase()} · {head.source.licence.toUpperCase()}</span>
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- a dictionary's own page, not a route of ours -->
						<a href={head.source.url} target="_blank" rel="noreferrer">{m.lookup_page()}</a>
					</div>
				{/if}
			{/if}
		{/if}
	</div>

	{#if onfoot && token?.lookupable}
		<div class="keep">
			{#if canKeep}
				<button type="button" onclick={() => foot('highlight')}>{m.reader_menu_highlight()}</button>
				<button type="button" onclick={() => foot('note')}>{m.reader_hl_note()}</button>
			{/if}
			<button type="button" onclick={() => foot('more')}>{m.lookup_select_more()}</button>
		</div>
	{/if}
	<div class="foot" class:dashed={incognito}>
		{#if incognito}
			<span class="fl">{m.lookup_not_logged_no_candidates()}</span>
			<span class="fr dashed">{m.clip_incognito()}</span>
		{:else if !pack.mining}
			<span class="fl">{m.lookup_not_logged()}</span>
			<span class="fr">{m.lookup_no_mining({ lang: langWord(pack.lang) })}</span>
		{:else if offline.serverOut || loggedHere}
			<span class="fl">{m.lookup_logged_here()}</span>
			<span class="fr">{offline.serverOut ? m.reader_image_offline() : m.lookup_to_send()}</span>
		{:else}
			<span class="fl"
				>{counts
					? m.lookup_logged_nth({ nth: counts.nth, n: num(counts.nth) })
					: m.lookup_logged()}</span
			>
			<span class="fr">{counts ? m.lookup_session({ n: num(counts.session) }) : ''}</span>
		{/if}
	</div>
</section>

<style>
	/* The reader's dark controls, with hand-set measures. */
	.panel {
		position: fixed;
		z-index: 35;
		display: flex;
		flex-direction: column;
		background: var(--surface-page);
		color: var(--text-1);
		user-select: none;
	}
	.bottom,
	.phone {
		left: 0;
		right: 0;
		bottom: 0;
		height: min(600px, 60dvh);
		border-top: var(--rule-strong);
	}
	.top {
		left: 0;
		right: 0;
		top: 0;
		height: min(600px, 60dvh);
		border-bottom: var(--rule-strong);
	}
	.side {
		top: 0;
		bottom: 0;
		right: 0;
		width: 420px;
		border-left: var(--rule-strong);
	}
	.side.left {
		right: auto;
		left: 0;
		border-left: 0;
		border-right: var(--rule-strong);
	}
	.head {
		display: flex;
		align-items: stretch;
		flex-shrink: 0;
		height: 56px;
		border-bottom: var(--rule-strong);
	}
	.ctx {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		padding: 0 24px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.cell {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border: 0;
		border-left: var(--rule-strong);
		background: none;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.cell.x {
		font-size: 18px;
		letter-spacing: 0;
	}
	.words {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 6px 2px;
		flex-shrink: 0;
		max-height: 40%;
		overflow-y: auto;
		padding: 18px 24px 20px;
		border-bottom: var(--rule-strong);
		font: 500 var(--words-size, 30px) / 1 var(--words-family, var(--font-sans));
	}
	.w {
		display: flex;
		align-items: flex-end;
		min-height: 58px;
		padding: 0 5px 6px;
		border: 0;
		border-bottom: 1px solid var(--text-1);
		background: transparent;
		color: var(--text-1);
		font: inherit;
		cursor: pointer;
	}
	.w.p {
		padding: 0 0 6px;
		color: var(--text-2);
		border-bottom-color: var(--text-2);
		cursor: default;
	}
	.w.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
		border-bottom-color: var(--text-inverse);
	}
	rt {
		padding-bottom: 3px;
		font-size: 0.46em;
		font-weight: 400;
		color: var(--text-2);
	}
	.w.on rt {
		color: var(--line-2);
	}
	.note {
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
		padding-bottom: 6px;
	}
	.entry {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
	}
	.hw {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 16px;
		padding: 20px 24px 6px;
	}
	.lemma {
		font:
			500 36px/1.1 'IBM Plex Sans JP',
			var(--font-sans);
	}
	.readings {
		flex: 1;
		font:
			400 17px 'IBM Plex Sans JP',
			var(--font-sans);
		color: var(--text-2);
	}
	.common {
		padding: 5px 8px;
		border: 1px solid var(--line-2);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
	}
	.infl {
		padding: 0 24px 16px;
		font:
			400 13px var(--font-mono),
			'IBM Plex Sans JP',
			monospace;
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.sense-block {
		display: flex;
		gap: 14px;
		padding: 16px 24px;
		border-top: var(--hairline);
	}
	.n {
		width: 18px;
		flex-shrink: 0;
		font: 500 13px/22px var(--font-mono);
		color: var(--text-2);
	}
	.senses {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.pos {
		font: 500 12px/22px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.sense {
		display: flex;
		gap: 10px;
		font: 400 18px/1.4 var(--font-sans);
	}
	.sn {
		font: 400 13px/1.8 var(--font-mono);
		color: var(--text-2);
	}
	.source {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 14px 24px;
		border-top: var(--hairline);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.source a {
		color: inherit;
		text-decoration: none;
		border-bottom: 1px solid var(--text-2);
	}
	.offline {
		padding: 16px 24px;
		border-top: var(--hairline);
	}
	.ot {
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
	}
	.offline p {
		margin: 10px 0 0;
		max-width: 560px;
		font: 400 16px/1.5 var(--font-sans);
		color: var(--text-2);
	}
	/* The foot's row of three, over LOGGED. */
	.keep {
		display: flex;
		flex-shrink: 0;
		align-items: stretch;
		height: 56px;
		border-top: var(--hairline);
	}
	.keep button {
		display: flex;
		flex: 1 1 0%;
		align-items: center;
		justify-content: center;
		padding: 0 18px;
		border: 0;
		border-left: var(--hairline);
		background: transparent;
		color: var(--text-1);
		font: 500 13px/1 var(--font-mono);
		letter-spacing: 0.06em;
		cursor: pointer;
		white-space: nowrap;
	}
	.keep button:first-child {
		border-left: 0;
	}
	.foot {
		display: flex;
		align-items: stretch;
		flex-shrink: 0;
		height: 56px;
		border-top: var(--hairline);
	}
	.foot.dashed {
		border-top: 2px dashed var(--text-2);
	}
	.fl,
	.fr {
		display: flex;
		align-items: center;
		padding: 0 24px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.fl {
		flex: 1;
		color: var(--text-2);
	}
	.fr {
		border-left: var(--rule-strong);
	}
	.fr.dashed {
		border-left: 1px dashed var(--text-1);
	}
</style>
