<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { m } from '$lib/paraglide/messages';

	/**
	 * Any screen that answered with an error, drawn inside the root layout, in
	 * the reader's language. The status and the server's own message keep
	 * SvelteKit's plain shape (`<h1>404</h1>`, the message under it), and the
	 * message is drawn as sent: one already in the reader's language (HELP's
	 * NO SUCH TOPIC) stays so, and an English one (`Not Found`) is not guessed
	 * at. The page a client that cannot start draws (`500 | Internal Error`,
	 * tests/deploy-reload.e2e.ts) is SvelteKit's own, not this one: this needs
	 * the root layout, which is what failed to load there.
	 */
	const notFound = $derived(page.status === 404);
</script>

<svelte:head><title>{page.status} · tsundoku</title></svelte:head>

<section class="error">
	<h1>{page.status}</h1>
	{#if page.error?.message}<p class="message">{page.error.message}</p>{/if}
	<p class="line">{notFound ? m.error_not_found() : m.error_other()}</p>
	<a class="home" href={resolve('/')}><span aria-hidden="true">←</span> {m.name_library()}</a>
</section>

<style>
	.error {
		display: flex;
		flex-direction: column;
		gap: 20px;
		max-width: 720px;
		padding: 64px 64px 48px;
	}
	@media (max-width: 599px) {
		.error {
			padding: 40px 24px 32px;
		}
	}
	h1 {
		margin: 0;
		font: var(--type-title-lg);
		color: var(--text-1);
	}
	.message {
		margin: 0;
		font: var(--type-label);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
		overflow-wrap: anywhere;
	}
	.line {
		margin: 0;
		font: var(--type-body);
		color: var(--text-2);
		text-wrap: pretty;
	}
	.home {
		align-self: flex-start;
		font: var(--type-control);
		letter-spacing: 0.04em;
		color: var(--text-1);
		text-decoration: none;
	}
</style>
