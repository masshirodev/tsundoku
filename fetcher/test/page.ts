// The test page: tsundoku's real fetcher client, driven through every case the
// browser test asserts, with what it saw posted back to the server (Firefox
// cannot be read from directly: Playwright does not load add-ons there).
import { connectFetcher } from '../../src/lib/web/fetcher-client.ts';
import type { FetcherResponse } from '../../src/lib/fetcher/protocol.ts';
import { ENGINE_AGENT } from './shared.ts';

const label = new URLSearchParams(location.search).get('label') ?? 'page';
const port = location.port;
const clearanceSite = `http://localhost:${port}`;
const plainSite = `http://[::1]:${port}`;

function report(result: unknown) {
	return fetch(`/results?label=${label}`, { method: 'POST', body: JSON.stringify(result) });
}

function summary(response: FetcherResponse) {
	return {
		status: response.status,
		url: response.url,
		redirected: response.redirected,
		headers: response.headers,
		bytes: [...response.body],
		text: new TextDecoder().decode(response.body)
	};
}

async function attempt<T>(run: () => Promise<T>) {
	try {
		return { ok: true, value: await run() };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

async function main() {
	const connection = await connectFetcher(window, { timeoutMs: 5000 });
	if (connection.state !== 'ready') return report({ state: connection.state });
	const { fetcher } = connection;

	// The test visits the clearance site in a tab first, as a visitor would.
	for (let i = 0; i < 300; i++) {
		const { cookiesSet } = await (await fetch('/state')).json();
		if (cookiesSet) break;
		await new Promise((r) => setTimeout(r, 100));
	}

	const cases: Record<string, unknown> = {};
	cases.clearance = await attempt(async () =>
		summary(
			await fetcher.fetch({
				url: `${clearanceSite}/echo?case=clearance#fragment`,
				headers: [
					['User-Agent', ENGINE_AGENT],
					['Referer', `${clearanceSite}/from`],
					['Cookie', 'page=evil'],
					['Accept-Encoding', 'x-made-up'],
					['X-Tsundoku-Test', 'yes']
				]
			})
		)
	);
	cases.post = await attempt(async () =>
		summary(
			await fetcher.fetch({
				url: `${plainSite}/echo?case=post&binary=1`,
				method: 'post',
				headers: [
					['User-Agent', ENGINE_AGENT],
					['Origin', plainSite],
					['Content-Type', 'application/octet-stream']
				],
				body: Uint8Array.from({ length: 256 }, (_, i) => i)
			})
		)
	);
	cases.gzip = await attempt(async () =>
		summary(await fetcher.fetch({ url: `${plainSite}/echo?case=gzip&gzip=1` }))
	);
	cases.redirect = await attempt(async () =>
		summary(await fetcher.fetch({ url: `${plainSite}/redirect` }))
	);
	// Eight at once to one URL, each with its own Referer: each must arrive
	// with its own, which only holds if their rules never overlap.
	cases.same = await attempt(() =>
		Promise.all(
			Array.from({ length: 8 }, (_, i) =>
				fetcher
					.fetch({
						url: `${clearanceSite}/echo?case=same`,
						headers: [
							['Referer', `${clearanceSite}/ref/${i}`],
							['X-Seq', String(i)]
						]
					})
					.then((r) => r.status)
			)
		)
	);
	cases.many = await attempt(() =>
		Promise.all(
			Array.from({ length: 8 }, (_, i) =>
				fetcher
					.fetch({
						url: `${plainSite}/echo?case=many&n=${i}`,
						headers: [
							['User-Agent', `${ENGINE_AGENT} n${i}`],
							['Referer', `${plainSite}/ref/${i}`]
						]
					})
					.then((r) => r.status)
			)
		)
	);
	// A server of the reader's own (OPDS; doc/OPDS.md, "Through the fetcher"):
	// its sign-in goes as the page asked, and a 401 that asks for Basic comes
	// back to the page as an answer, never as the browser's own sign-in window.
	cases.signedIn = await attempt(async () =>
		summary(
			await fetcher.fetch({
				url: `${plainSite}/echo?case=signed-in`,
				headers: [
					['Authorization', 'Basic cmVhZGVyOm9wZW4tc2VzYW1l'],
					['X-API-Key', 'komga-key']
				]
			})
		)
	);
	cases.challenge = await attempt(async () =>
		summary(await fetcher.fetch({ url: `${plainSite}/challenge` }))
	);
	cases.unreachable = await attempt(() => fetcher.fetch({ url: 'http://127.0.0.1:1/' }));
	// The reader's own network (c1140). The development build allows
	// 127.0.0.1, localhost and [::1] for this test; 127.0.0.2 is loopback all
	// the same, and refused: asked for, redirected to, and (in Chromium, whose
	// test maps the name there) where a public-looking name led.
	cases.privateLiteral = await attempt(() =>
		fetcher.fetch({ url: `http://127.0.0.2:${port}/echo?case=literal` })
	);
	cases.privateHop = await attempt(() =>
		fetcher.fetch({ url: `${clearanceSite}/redirect-private` })
	);
	cases.rebind = await attempt(() =>
		fetcher.fetch({ url: `http://rebind.test:${port}/echo?case=rebind` })
	);
	cases.notHttp = await attempt(() => fetcher.fetch({ url: 'file:///etc/hostname' }));

	return report({
		state: 'ready',
		protocol: fetcher.protocol,
		version: fetcher.version,
		transport: fetcher.transport,
		access: fetcher.access,
		userAgent: navigator.userAgent,
		cases
	});
}

/**
 * The ask (c1156): a button that asks the fetcher to allow 127.0.0.2 on this
 * port, then fetches it. The test presses it for real, so the page has the
 * activation an ask needs, and answers in the fetcher's own window. Each
 * press reports `ask-<n>` with the answer and the fetch after it.
 */
async function askPage() {
	const connection = await connectFetcher(window, { timeoutMs: 5000 });
	if (connection.state !== 'ready') return report({ state: connection.state });
	const { fetcher } = connection;
	// An ask with no press behind it, made at once: refused as no-press.
	const unpressed = await fetcher.allow('127.0.0.2', port);
	await report({ state: 'ready', unpressed });
	let n = 0;
	const button = document.createElement('button');
	button.textContent = 'ASK';
	button.addEventListener('click', async () => {
		const at = ++n;
		const answer = await fetcher.allow('127.0.0.2', port);
		const after = await attempt(async () =>
			summary(await fetcher.fetch({ url: `http://127.0.0.2:${port}/echo?case=allowed-${at}` }))
		);
		await fetch(`/results?label=ask-${at}`, {
			method: 'POST',
			body: JSON.stringify({ answer, after })
		});
	});
	document.body.append(button);
}

if (label === 'ask') askPage().catch((error) => report({ state: 'crashed', error: String(error) }));
else main().catch((error) => report({ state: 'crashed', error: String(error) }));
