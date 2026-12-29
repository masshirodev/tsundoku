<script lang="ts">
	import { tick } from 'svelte';
	import Cover from './Cover.svelte';
	import Badge from './Badge.svelte';
	import RatingBars from './RatingBars.svelte';
	import RatingSlider from '$lib/components/controls/RatingSlider.svelte';
	import {
		groupBadge,
		seasonDepth,
		volumeStack,
		type GroupedSeasons,
		type GroupedVolumes,
		type SeasonSpot,
		type VolumeSpot
	} from '$lib/library/grouped';
	import { seasonCoverSrc, volumeCoverSrc } from '$lib/library/links';
	import type { Rating } from '$lib/library/types';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';

	/**
	 * One cell of the library grid. Badges are pinned flush to the cover's
	 * corners: FAV top-right, +N bottom-left, HIDDEN top-left, ↓N bottom-right.
	 *
	 * With `onfavourite` and `onrate`, both are edited on the tile itself
	 * (doc/LIBRARY.md): the top-right corner toggles FAV in one tap, and the
	 * rating bars open the blocky slider over the foot of the tile. Neither opens
	 * the series, and neither is offered while selecting, when every tap is a
	 * pick.
	 *
	 * A press is a tap; a long press (450ms, or the context menu) opens the
	 * sheet. A pointer that travels is a scroll, not a press, so it cancels both
	 * -- otherwise flicking through 800 covers on a tablet opens one.
	 */
	let {
		title,
		src,
		hue,
		volumes = null,
		seasons = null,
		rating = 0,
		favourite = false,
		favUnsaved = false,
		ratingUnsaved = false,
		newCount = 0,
		hidden = false,
		cached = null,
		kept = null,
		selectable = false,
		selected = false,
		dimmed = false,
		indexing = false,
		languages = [],
		onpress,
		onlongpress,
		onfavourite,
		onrate,
		focusId,
		startFocus = false,
		meta = ''
	}: {
		title: string;
		src?: string | null;
		hue: number;
		/**
		 * A series grouped from volumes: its tile is the Work's stack, filled
		 * with the volumes' own covers, and `VOLUMES · n` where a Work's badge
		 * sits (doc/LIBRARY.md, "Grouped series"). Absent, the tile draws exactly
		 * as it always did.
		 */
		volumes?: GroupedVolumes | null;
		/**
		 * A show merged from seasons: the same stack, of the covers its other
		 * seasons wore when they joined, or stripes, with `SEASONS · n` in the
		 * badge's cell. Its face is always the show's own cover.
		 */
		seasons?: GroupedSeasons | null;
		rating?: Rating;
		favourite?: boolean;
		/**
		 * The FAV (or the rating) drawn is a tap that is not stored yet, so it
		 * is drawn dashed (doc/WAITING.md, "Writes that fail").
		 * Default false: every other user of the tile draws a stored value.
		 */
		favUnsaved?: boolean;
		ratingUnsaved?: boolean;
		newCount?: number;
		hidden?: boolean;
		cached?: number | null;
		/** Chapters kept on the phone (doc/OFFLINE.md, "Kept on the phone"): ↓N on the accent, online or not. */
		kept?: number | null;
		selectable?: boolean;
		selected?: boolean;
		dimmed?: boolean;
		indexing?: boolean;
		/** A folded book's languages, the one it opens in first (doc/EDITIONS.md). */
		languages?: string[];
		onpress?: () => void;
		onlongpress?: () => void;
		onfavourite?: (on: boolean) => void;
		onrate?: (rating: Rating) => void;
		/** Where focus comes back to after a trip away (doc/FOCUS.md). */
		focusId?: string;
		/** The screen's first arrow lands here (doc/FOCUS.md). */
		startFocus?: boolean;
		/** The TV focus line's second line: kind, progress, +N, FAV. */
		meta?: string;
	} = $props();

	const editable = $derived(!selectable);
	let picking = $state(false);
	let tile = $state<HTMLElement | null>(null);

	/**
	 * A grouped series' face and stack. The face is the series' own cover;
	 * behind it stand the next two volumes. A series with no cover borrows a
	 * volume's, and the borrowing walks forward while every volume it can see
	 * answers with nothing, so it is the first that has one. At most two ever
	 * stand behind, and a volume with no readable entry is never asked for --
	 * the route answers 404 for a missing file, and its stripes are the state.
	 *
	 * Lifetime: `borrowAt`, `loaded`, `failed` and `faceShown` live as long as
	 * this tile. A later volume that loads once the ones before it are clear,
	 * or a run of three that answers with nothing, writes `borrowAt`; an
	 * image's own onload/onerror writes the other three. A new set of spots (a
	 * reload of the card's data, or a different card in the same place) resets
	 * them; a full page load makes new ones.
	 */
	let borrowAt = $state(0);
	/** Volume positions whose cover did load. */
	let loaded = $state<number[]>([]);
	/** Volume positions whose cover did not (a 404, or a file that is gone). */
	let failed = $state<number[]>([]);
	/** A borrowed image is on screen, so the stripes' title must stay off it. */
	let faceShown = $state(false);
	const stack = $derived(volumes ? volumeStack(volumes, !!src, borrowAt) : null);
	const badge = $derived(groupBadge({ volumes, seasons }));
	/** Drawn as a Work is: the stack's offsets, FAV and HIDDEN on the face. */
	const grouped = $derived(!!volumes || !!seasons);
	/** How many sheets stand behind a merged show's face. */
	const sheets = $derived(seasons && !volumes ? seasonDepth(seasons) : 0);
	const borrowing = $derived(!!volumes && !src);
	/** The spots this group really has, in reading order. */
	const visible = $derived(
		volumes ? volumes.spots.slice(0, Math.max(0, volumes.count)) : ([] as VolumeSpot[])
	);
	const behind = $derived(
		(stack?.behind ?? []).map((spot) => ({ spot, at: visible.indexOf(spot) }))
	);
	const faceAt = $derived(stack?.face ? visible.indexOf(stack.face) : -1);
	/** The URL each spot asks, chosen cover's version included: what a reset keys on. */
	const spotKey = $derived(
		volumes ? `${volumes.count}|${visible.map((s) => spotSrc(s) ?? '-').join(',')}` : ''
	);

	function sheetSrc(spot: SeasonSpot | undefined): string | null {
		return spot?.cover ? seasonCoverSrc({ ...spot, cover: spot.cover }) : null;
	}

	/** A volume's cover URL, as the series screen's volume heads ask for it. */
	function spotSrc(spot: VolumeSpot): string | null {
		return spot.entry == null ? null : volumeCoverSrc(spot.entry, spot.chosen);
	}

	/**
	 * The face borrows the first volume whose cover really answers. A later
	 * volume that loaded moves to the front, but only once every spot between
	 * the face and it has answered with nothing: a slow V2 must not hand the
	 * face to a V3 that answered first. A spot that never answers holds the
	 * face striped until the tile is rebuilt, which is that state's truth, not
	 * a guess. When the face and the two behind it have all answered with
	 * nothing and more volumes remain, the borrowing advances one place so the
	 * next is asked -- after the fourth spot there is nothing left to ask, and
	 * the face keeps the stripes. Advancing only after an answer is what keeps
	 * the requests to one per spot.
	 */
	$effect(() => {
		if (!borrowing || !volumes) return;
		const face = visible[faceAt];
		const faceLost = !face || face.entry == null || failed.includes(faceAt);
		if (!faceLost) return;
		const next = loaded.filter((i) => i > borrowAt).sort((a, b) => a - b)[0];
		if (next !== undefined) {
			const between = visible.slice(borrowAt, next);
			if (!between.every((spot, i) => spot.entry == null || failed.includes(borrowAt + i))) return;
			borrowAt = next;
			faceShown = false;
			return;
		}
		const last = visible.length - 1;
		if (last < 0 || borrowAt + 3 > last) return;
		const probed = [borrowAt, borrowAt + 1, borrowAt + 2];
		const answered = probed.every((i) => visible[i].entry == null || failed.includes(i));
		if (!answered) return;
		borrowAt += 1;
		faceShown = false;
	});

	/**
	 * The card's data reloaded under the same tile with other spots: start the
	 * walk over, then read back what the images still on screen already know.
	 * An `<img>` whose src did not change fires no second onload, so without
	 * that read a loaded borrowed cover would be drawn as stripes with the
	 * title across it until the tile is rebuilt.
	 */
	let resetKey = '';
	$effect(() => {
		if (spotKey === resetKey) return;
		resetKey = spotKey;
		borrowAt = 0;
		loaded = [];
		failed = [];
		faceShown = false;
		void tick().then(settleFromImages);
	});

	/** What each drawn volume image has already answered, read from the image itself. */
	function settleFromImages() {
		for (const img of tile?.querySelectorAll<HTMLImageElement>('img[data-at]') ?? []) settle(img);
	}

	/**
	 * Record what one image answered, from the image's own state and not from
	 * the event that woke us: an element is reused when the walk moves on, so
	 * the previous volume's load or error can arrive after its `src` and
	 * `data-at` already name the next volume. Such an answer is stale -- a
	 * newer request is pending (`complete` is false), or the image says the
	 * opposite -- and its own event will follow.
	 */
	function settle(img: HTMLImageElement, said?: 'load' | 'error') {
		if (!img.complete) return;
		const ok = img.naturalWidth > 0;
		if (said && (said === 'load') !== ok) return;
		const at = Number(img.dataset.at);
		img.hidden = !ok;
		if (ok) {
			coverLoaded(at);
			if (img.classList.contains('borrowed')) faceShown = true;
		} else {
			if (img.classList.contains('borrowed')) faceShown = false;
			coverFailed(at);
		}
	}

	function coverLoaded(at: number) {
		if (at >= 0 && !loaded.includes(at)) loaded = [...loaded, at];
	}
	function coverFailed(at: number) {
		if (at >= 0 && !failed.includes(at)) failed = [...failed, at];
	}
	function answered(e: Event, said: 'load' | 'error') {
		settle(e.currentTarget as HTMLImageElement, said);
	}

	// The picker closes on a tap anywhere else, or Esc, without choosing.
	$effect(() => {
		if (!picking) return;
		const away = (e: PointerEvent) => {
			if (!tile?.contains(e.target as Node)) picking = false;
		};
		const esc = (e: KeyboardEvent) => {
			if (e.key === 'Escape') picking = false;
		};
		window.addEventListener('pointerdown', away, true);
		window.addEventListener('keydown', esc);
		return () => {
			window.removeEventListener('pointerdown', away, true);
			window.removeEventListener('keydown', esc);
		};
	});
	$effect(() => {
		if (!editable) picking = false;
	});

	function rate(n: Rating) {
		picking = false;
		if (n !== rating) onrate?.(n);
	}

	const HOLD_MS = 450;
	const SLOP_PX = 10;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let start: { x: number; y: number } | null = null;
	let longFired = false;

	/**
	 * The menu came from a pointer. Only then is a click on its heels the
	 * release's own, to swallow: MENU and a held OK send no click at all, and
	 * swallowing the next one would eat the press that follows.
	 */
	let fromPointer = false;

	function cancel() {
		if (timer) clearTimeout(timer);
		timer = null;
		start = null;
	}

	function down(e: PointerEvent) {
		// Reset for every press, not only the primary button: a right-click
		// opens the sheet through `contextmenu`, which sets this, and nothing
		// else would clear it before the next right-click.
		longFired = false;
		fromPointer = true;
		if (e.button !== 0) return;
		start = { x: e.clientX, y: e.clientY };
		timer = setTimeout(() => {
			timer = null;
			longFired = true;
			onlongpress?.();
		}, HOLD_MS);
	}

	function move(e: PointerEvent) {
		if (!start) return;
		if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > SLOP_PX) cancel();
	}

	function click() {
		cancel();
		if (longFired) {
			longFired = false;
			return;
		}
		onpress?.();
	}

	function contextmenu(e: MouseEvent) {
		e.preventDefault();
		cancel();
		if (!longFired) onlongpress?.();
		longFired = longFired || fromPointer;
		fromPointer = false;
	}
</script>

{#if indexing}
	<div class="tile" data-state="indexing">
		<Cover hue={0} dashed label={m.parts_indexing()} />
		<div class="skel-title"></div>
		<div class="skel-rating"></div>
	</div>
{:else}
	<div class="tile" class:grouped class:dimmed bind:this={tile} data-hover="group">
		<button
			type="button"
			class="open"
			data-hover="off"
			aria-pressed={selectable ? selected : undefined}
			data-focus-id={focusId}
			data-focus-start={startFocus ? '' : undefined}
			data-focus-line={meta ? '' : undefined}
			data-focus-title={meta ? title : undefined}
			data-focus-meta={meta || undefined}
			data-focus-rating={meta ? rating : undefined}
			onpointerdown={down}
			onpointermove={move}
			onpointerup={() => timer && cancel()}
			onpointercancel={cancel}
			onpointerleave={cancel}
			onclick={click}
			oncontextmenu={contextmenu}
		>
			<span class="stk" class:grouped>
				{#if stack}
					<!-- The next volumes' own covers, farthest first; a volume with no
					     cover keeps the stripes Cover draws underneath. While the face is
					     borrowing, each loads its own image so a failed face can be
					     replaced by the first that really answers; once a volume has
					     answered with nothing it is not asked again. -->
					{#each [1, 0] as k (k)}
						{@const b = behind[k]}
						{#if b}
							<span class={k === 1 ? 's2' : 's1'}>
								<Cover src={borrowing ? null : spotSrc(b.spot)} {hue} />
								{#if borrowing && b.spot.entry != null && !failed.includes(b.at)}
									<img
										class="slot"
										data-at={b.at}
										src={spotSrc(b.spot) ?? undefined}
										alt=""
										loading="lazy"
										decoding="async"
										onload={(e) => answered(e, 'load')}
										onerror={(e) => answered(e, 'error')}
									/>
								{/if}
							</span>
						{/if}
					{/each}
				{:else if sheets}
					<!-- A merged show's other seasons: one sheet for two, two for three
					     or more, each the cover kept for it, or stripes. -->
					{#each [1, 0] as k (k)}
						{#if k < sheets}
							<span class={k === 1 ? 's2' : 's1'}
								><Cover src={sheetSrc(seasons?.behind[k])} {hue} /></span
							>
						{/if}
					{/each}
				{/if}
				<span class="face">
					<Cover {src} {hue} ring={selected} stripeTitle={faceShown ? undefined : title}>
						{#if stack?.face && stack.face.entry != null && !failed.includes(faceAt)}
							<!-- The series has no cover of its own: its face borrows this
							     volume's, and a later one's that loads takes its place. -->
							<img
								class="borrowed"
								data-at={faceAt}
								src={spotSrc(stack.face) ?? undefined}
								alt=""
								loading="lazy"
								decoding="async"
								onload={(e) => answered(e, 'load')}
								onerror={(e) => answered(e, 'error')}
							/>
						{/if}
						{#if hidden}
							<!-- A grouped tile is drawn as a Work is, whose HIDDEN sits
							     bottom-left (WorkTile). -->
							<Badge tone="reveal" corner={grouped ? 'bottom-left' : 'top-left'}
								>{m.browse_hidden()}</Badge
							>
						{/if}
						{#if badge}
							<!-- Both words, one shown by the tile's width; the long one stays
							     the accessible name when the short one is drawn. -->
							<span class="bdg wb"
								><span class="long">{badge.long}</span><span class="short" aria-hidden="true"
									>{badge.short}</span
								></span
							>
						{/if}
						{#if !(editable && onfavourite)}
							{#if favUnsaved}
								<!-- The plain drawing of a tap not stored. A failed UNFAV draws
								     no badge at all, so the corner has to carry the mark by itself. -->
								<span class="fav-plain unsaved">
									{#if favourite}
										<Badge tone="accent" corner="top-right">{m.dupes_fav()}</Badge>
									{:else}
										<span class="ghost" aria-hidden="true">☆</span>
									{/if}
								</span>
							{:else if favourite}
								<Badge tone="accent" corner="top-right">{m.dupes_fav()}</Badge>
							{/if}
						{/if}
						<!-- On a grouped tile HIDDEN holds the bottom-left corner, as on a Work. -->
						{#if !(grouped && hidden)}
							{#if newCount > 0}<Badge corner="bottom-left">+{num(newCount)}</Badge>
							{:else if languages.length > 1}<Badge corner="bottom-left"
									>{languages.join(' · ')}</Badge
								>{/if}
						{/if}
						{#if kept != null && kept > 0}<Badge tone="accent" corner="bottom-right"
								>↓ {num(kept)}</Badge
							>{:else if cached != null}<Badge tone="inverse" corner="bottom-right"
								>↓ {num(cached)}</Badge
							>{/if}
						{#if selectable}
							<span class="check" class:on={selected} aria-hidden="true">{selected ? '✓' : ''}</span
							>
						{/if}
					</Cover>
				</span>
			</span>
			<span class="title">{title}</span>
		</button>

		{#if editable && onrate}
			<button
				type="button"
				class="rating"
				class:unsaved={ratingUnsaved}
				aria-label={rating === 0
					? m.parts_rate_unrated()
					: m.parts_rate_rated({ n: String(rating) })}
				aria-expanded={picking}
				data-focus-skip
				onclick={() => (picking = !picking)}
			>
				<RatingBars value={rating} />
			</button>
		{:else if ratingUnsaved}
			<div class="rating-plain unsaved"><RatingBars value={rating} /></div>
		{:else}
			<RatingBars value={rating} />
		{/if}

		{#if editable && onfavourite}
			<button
				type="button"
				class="fav"
				class:unsaved={favUnsaved}
				aria-label={m.parts_favourite()}
				aria-pressed={favourite}
				data-focus-skip
				onclick={() => onfavourite(!favourite)}
			>
				{#if favourite}
					<Badge tone="accent" corner="top-right">{m.dupes_fav()}</Badge>
				{:else}
					<span class="ghost" aria-hidden="true">☆</span>
				{/if}
			</button>
		{/if}

		{#if picking}
			<!-- The blocky slider, compact at the tile's foot (doc/SERIES.md, "Rating"). -->
			<div class="picker">
				<RatingSlider
					value={rating}
					label={null}
					height={44}
					phoneHeight={44}
					zeroWidth={28}
					phoneZeroWidth={24}
					borderTop={false}
					borderBottom={false}
					fontSize={14}
					onchange={(n) => rate(n as Rating)}
				/>
			</div>
		{/if}
	</div>
{/if}

<style>
	.tile {
		position: relative;
		background: var(--surface-page);
		padding: 10px;
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
		container-type: inline-size;
	}
	button {
		/* reset the button */
		border: 0;
		border-radius: 0;
		margin: 0;
		color: inherit;
		text-align: left;
		font: inherit;
		cursor: pointer;
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
		touch-action: manipulation;
		background: transparent;
		padding: 0;
	}
	.open {
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
	}
	/*
	 * The mark is around the cover, not the button: the tile's title is not
	 * what a D-pad user is pointing at (doc/FOCUS.md, "The mark").
	 */
	.open:focus-visible {
		box-shadow: none;
	}
	/* The mark is round the face alone: a grouped tile's stack is not a second
	   thing to point at. */
	.open:focus-visible .stk > .face :global(.cover) {
		box-shadow: var(--focus-ring);
	}
	/*
	 * A grouped series (doc/LIBRARY.md, "Grouped series"): the Work's offsets,
	 * filled with the volumes' own covers, or a merged show's other seasons'. `.stk` is the cover's box only when grouped, so every plain tile's
	 * layout is the one it had. The next two sheets sit behind the face at 5px
	 * and 10px, each held off by a 1px page gap, and the stack draws no more
	 * than the series holds.
	 */
	/* The width is said outright here too, as Cover says its own: an older
	   Chromium (131 and before) sizes a wrapper that is only stretched to 0 x 0,
	   and the cover in it with it (doc/COVERS.md, "On older browsers"). */
	.stk,
	.face {
		display: block;
		width: 100%;
	}
	.stk.grouped {
		position: relative;
		isolation: isolate;
		margin-top: 10px;
		width: calc(100% - 10px);
	}
	.stk.grouped > .face {
		position: relative;
		z-index: 2;
		display: block;
	}
	.stk.grouped > .s1,
	.stk.grouped > .s2 {
		position: absolute;
		left: 0;
		top: 0;
		width: 100%;
		outline: 1px solid var(--surface-page);
	}
	.stk.grouped > .s2 {
		transform: translate(10px, -10px);
		z-index: 0;
	}
	.stk.grouped > .s1 {
		transform: translate(5px, -5px);
		z-index: 1;
	}
	/* The borrowed face fills the cover's box; the stripes stay underneath. */
	.borrowed,
	.slot {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	/* VOLUMES · n, in the WORK · n cell (WorkTile's badge). */
	.bdg {
		position: absolute;
		z-index: 2;
		font: 500 12px var(--font-mono);
		padding: 2px 5px;
		white-space: nowrap;
	}
	.bdg.wb {
		left: 0;
		top: 0;
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.bdg .short {
		display: none;
	}
	/*
	 * Under this width the face cannot hold FAV beside the full word with a
	 * two-digit count, so the badge says the short one. Measured: the full
	 * `VOLUMES · 10` is 94 px and FAV 31 px, so the face needs 125 px, which is
	 * a 135 px container (the face is the tile's content less the stack's
	 * 10 px). By width, not by FAV, so a row of tiles reads alike.
	 */
	@container (width < 135px) {
		.bdg .long {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
			white-space: nowrap;
		}
		.bdg .short {
			display: inline;
		}
	}
	.tile:has(.open:active) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* The bars are 4px; the button reaches into the gap above and the padding
	   below so a finger finds it, and across the tile's padding so its hover
	   runs the tile's full width, without moving anything. */
	.rating {
		display: block;
		padding: 8px 10px;
		margin: -8px -10px;
	}
	.fav {
		position: absolute;
		top: 10px;
		right: 10px;
		width: 44px;
		height: 44px;
	}
	/*
	 * A grouped tile's face is inset by the stack's own offsets, so the control
	 * follows it: otherwise FAV sits at the stack's outer corner (10px up and
	 * right of the face) and, in SELECT, jumps onto the face when the badge
	 * moves inside Cover. A plain tile's `.fav` is unchanged.
	 */
	.tile.grouped .fav {
		top: 20px;
		right: 20px;
	}
	/* The same box as the control it stands in for, inside the cover's corner:
	   no tap of its own, so a press still picks the tile. */
	.fav-plain {
		position: absolute;
		top: 0;
		right: 0;
		width: 44px;
		height: 44px;
	}
	.rating-plain {
		padding: 8px 10px;
		margin: -8px -10px;
	}
	.ghost {
		position: absolute;
		top: 0;
		right: 0;
		padding: 2px 5px;
		font: var(--type-badge);
		background: var(--surface-page);
		color: var(--text-2);
		opacity: 0.75;
	}
	.picker {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 2;
		border-top: var(--rule-strong);
		background: var(--surface-page);
	}
	.dimmed {
		opacity: 0.35;
	}
	/* Not stored yet: the waiting line every control draws
	   (src/lib/styles/waiting.css, doc/WAITING.md), at a tile's offset; the
	   books grid's BookTile draws the same. */
	.rating.unsaved,
	.fav.unsaved,
	.rating-plain.unsaved,
	.fav-plain.unsaved {
		outline: var(--waiting-line);
		outline-offset: var(--waiting-on-tile);
	}
	.fav.unsaved,
	.fav.unsaved .ghost,
	.fav-plain.unsaved .ghost {
		color: var(--waiting-ink);
	}
	.title {
		font: var(--type-tile);
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		/* Two lines at any text size: 32 px at the tile's 13 px, and in em so
		   a larger text size (the phone app's textZoom, a browser's minimum
		   font size) grows the box with the type instead of cutting the second
		   line through the middle. */
		height: calc(32em / 13);
	}
	/* At the phone's 12px tile type (typography.css) 32em/13 is 29.5px, short
	   of two 15px lines, and the clamp's second line is cut: the board's box
	   stays 32px (wk.css, `.tile .tt`), in em for the same text zoom. */
	@media (max-width: 599px) {
		.title {
			height: calc(32em / 12);
		}
	}
	.check {
		position: absolute;
		/* Over the VOLUMES badge: the tick is the tile's state, and the badge is
		   decor. */
		z-index: 3;
		left: 6px;
		top: 6px;
		width: 26px;
		height: 26px;
		border: 2px solid var(--text-1);
		display: flex;
		align-items: center;
		justify-content: center;
		font: 700 15px var(--font-mono);
		color: var(--on-accent);
	}
	.check.on {
		border-color: var(--accent);
		background: var(--accent);
	}
	/*
	 * A grouped tile's unselected box is opaque: the group's badge sits under
	 * it, so a transparent box takes the badge's own colour for its border and
	 * shows the badge's text through it. `:not(.on)` keeps this rule from
	 * outranking `.check.on`'s accent. A plain tile is unchanged -- its check
	 * has no badge under it.
	 */
	.stk.grouped .check:not(.on) {
		background: var(--surface-page);
	}
	.skel-title {
		height: 10px;
		width: 70%;
		background: var(--line-1);
	}
	.skel-rating {
		height: 14px;
	}
	/*
	 * The TV: the cover is the tile. At 144px a caption is
	 * a dozen unreadable characters, and the focus line under the tabs names
	 * the cover in full. FAV and the rating are the tile's options (a held
	 * OK), not two more stops a 6-wide grid has to walk, so their buttons
	 * and the bars leave the cell.
	 */
	@media (pointer: none) and (min-width: 900px) {
		.open {
			gap: 0;
		}
		.title,
		.rating,
		.ghost {
			display: none;
		}
	}
</style>
