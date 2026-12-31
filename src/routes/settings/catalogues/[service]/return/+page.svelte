<script lang="ts">
	import { onMount } from 'svelte';
	import { deserialize } from '$app/forms';
	import { goto, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SERVICE_NAME } from '$lib/library/tracking';
	import { m } from '$lib/paraglide/messages';
	import { takenOver } from '$lib/web/takeover';
	import { signinOutcome, signinQuery, type SigninOutcome } from '../../../settings-band';

	/**
	 * A sign-in with the build's public app, both ends (doc/TRACKING.md, "In the
	 * web edition"). Opened with `?start`, it sends the reader to the catalogue
	 * the load named. Coming back, it reads the answer from its own address
	 * (AniList's token in the fragment, MAL's code in the query), takes it out
	 * of the address and of history at once, hands it to the action, and goes
	 * to SETTINGS with the band that says how it went.
	 */
	let { data } = $props();

	onMount(async () => {
		// Replaced, not pushed: Back from the catalogue skips this page.
		if (data.to) return location.replace(data.to);
		// Read once, never drawn: plain values. The fragment's first, then the query's.
		const answer: Record<string, string> = {};
		for (const part of [location.hash.slice(1), location.search.slice(1)])
			for (const [k, v] of new URLSearchParams(part)) answer[k] ??= v;
		// The token or code is never left in the address bar or in history.
		replaceState(resolve('/settings/catalogues/[service]/return', { service: data.service }), {});
		const body = new FormData();
		for (const k of ['state', 'access_token', 'expires_in', 'code', 'error'])
			if (answer[k]) body.set(k, answer[k]);
		let outcome: SigninOutcome = 'failed';
		try {
			const res = await fetch(location.pathname, {
				method: 'POST',
				headers: { 'x-sveltekit-action': 'true' },
				body
			});
			const result = deserialize(await res.text());
			// Lost with the tab that ran the server (takeover.ts): the sign-in may
			// have been kept, so the band must not say it failed.
			if (result.type === 'failure' && takenOver(result.data)) outcome = 'unsure';
			else if (result.type === 'success' || result.type === 'failure')
				outcome = signinOutcome(result.data?.outcome);
		} catch {
			// No answer from the server: the band says the sign-in failed.
		}
		const settings = `${resolve('/settings')}?${signinQuery({ signin: outcome, service: data.service })}`;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve()d, with the band's query
		await goto(settings, { replaceState: true });
	});
</script>

<svelte:head><title>{m.settings_signin_title()} · tsundoku</title></svelte:head>

<div class="return" role="status">
	{data.to
		? m.settings_signin_off({ name: SERVICE_NAME[data.service] })
		: m.settings_signin_back({ name: SERVICE_NAME[data.service] })}
</div>

<style>
	.return {
		padding: var(--pad);
		font: var(--type-control);
		color: var(--text-2);
	}
</style>
