import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { withAppBridge, type BridgeShape } from './app-bridge-stub';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The APK's own first screens (the first screen and the address screen;
 * android/app/src/main/assets/pair),
 * opened from the file the app ships, with no bridge: a remote, 960x540.
 *
 * This is **not** the app's loader. On a TV the page is served by
 * `WebViewAssetLoader` at `https://appassets.androidplatform.net/pair/index.html`;
 * here it is opened from the asset file itself, because a browser has
 * no loader and the page's scripts do not read `location.protocol`. What the
 * loader changes — `BridgeGuard`, `Back.kt` and the WebView client — is pinned
 * by the JVM tests and a check on a real TV (`doc/ANDROID.md`).
 *
 * Every bridge here is the message transport the APK injects
 * (`addWebMessageListener`), through the shared stand-in
 * (tests/app-bridge-stub.ts): it answers every read late and out of order,
 * and a probe's answer is a push (`window.__tvProbe`). The page also speaks
 * the old interface, for a WebView the APK falls back on; one case below
 * pairs through it.
 */
const page9 = pathToFileURL(
	join(process.cwd(), 'android/app/src/main/assets/pair/index.html')
).href;

type StubBridge = {
	/** Every origin the page asked the bridge to probe, in order. */
	probes: string[];
	/** Every origin the page stored. */
	remembered: string[];
	/** The probe last handed over, for a test that answers it itself. */
	pending: string;
};

declare global {
	interface Window {
		__bridge?: StubBridge;
		__bridgeRemembered?: (at: string) => Promise<void>;
		TsundokuTV?: Record<string, unknown>;
	}
}

/**
 * The APK's bridge (PairingBridge.kt) stood up before the page's script runs,
 * so the states only the real app reaches are reachable here too: a probe in
 * flight while a second launch arrives is one of them, and a file:// page has
 * no bridge to hold one.
 *
 * `probe` answers with the origin `Address.originOf` keeps (a path, a query and
 * userinfo dropped), never with the string it was handed, because that is what
 * the real bridge answers and what the page's guard must accept. `answer` is
 * what it says; `hold` leaves the probe on `window.__bridge.pending` instead, so
 * the test decides when and what the answer is.
 *
 * What `remember` was called with is also kept on this side of the page: a
 * superseded answer stores its address immediately before the navigation that
 * answer would cause, and a navigation takes the page's own record with it.
 */
async function stubBridge(
	page: Page,
	options: { hold?: boolean; answer?: boolean; shape?: BridgeShape } = {}
) {
	const remembered: string[] = [];
	await page.exposeFunction('__bridgeRemembered', (at: string) => {
		remembered.push(at);
	});
	await page.addInitScript(
		({ hold, answer }: { hold: boolean; answer: boolean }) => {
			const state: StubBridge = { probes: [], remembered: [], pending: '' };
			// The origin a typed whole address becomes once the bridge parses it.
			const clean = (at: string) => {
				try {
					const u = new URL(/^https?:\/\//i.test(at) ? at : 'http://' + at);
					return u.origin;
				} catch {
					return at;
				}
			};
			window.__bridge = state;
			window.TsundokuTV = {
				tvAddress: () => '192.168.1.31',
				prefix: () => '192.168.1.',
				defaultPort: () => 42143,
				remembered: () => state.remembered[state.remembered.length - 1] ?? '',
				remember: (at: string) => {
					state.remembered.push(clean(at));
					void window.__bridgeRemembered?.(clean(at));
				},
				forget: () => {
					state.remembered = [];
				},
				probe: (at: string) => {
					state.probes.push(at);
					state.pending = at;
					if (!hold) setTimeout(() => window.__tvProbe?.(clean(at), answer), 50);
				}
			};
		},
		{ hold: options.hold ?? false, answer: options.answer ?? false }
	);
	await withAppBridge(page, options.shape ?? 'message');
	return { remembered };
}

/**
 * The pair page, once it has read the bridge and drawn its first screen
 * (`data-routed`): it reads every value before it draws, and the stand-in
 * answers late, so a key pressed at once would land on no screen at all.
 */
async function open9(page: Page, url: string = page9) {
	await page.goto(url);
	await expect(page.locator('html[data-routed]')).toHaveCount(1);
}

/**
 * How wide a no-wrap line of monospace text is on a TV, in CSS px.
 *
 * This box's `monospace` is Iosevka, about 0.5 em a glyph, so a line that fits
 * here can still be cut off by an ellipsis on the TV. The asset asks for
 * `ui-monospace, 'Roboto Mono', monospace`, and a TV's WebView ends on Roboto
 * Mono or Android's own monospace, Droid Sans Mono: both advance every glyph
 * they have by 1229/2048 em (0.6001), read from the fonts' `hmtx` tables. A
 * glyph neither has (○, ✓, →) falls back to another font, so it is
 * counted at a whole em, the wide case.
 */
async function tvMonoWidth(page: Page, selector: string): Promise<number> {
	return page.locator(selector).evaluate((el) => {
		const size = parseFloat(getComputedStyle(el).fontSize);
		const text = (el as HTMLElement).innerText.trim();
		let ems = 0;
		for (const ch of text) ems += ch.codePointAt(0)! < 0x2500 ? 1229 / 2048 : 1;
		return ems * size;
	});
}

/**
 * Lays [selector] out as a TV does, in a real browser: every glyph advances by
 * a TV's 1229/2048 em ([tvMonoWidth] says where that comes from), by way of
 * `letter-spacing` over this box's own monospace, whatever its width is.
 *
 * Counting characters is not enough: `ceil(glyphs × 0.6 / width)`
 * says 131 characters take two lines of 96, and a TV draws three, because a
 * line can only break where a break is allowed and an address has almost no
 * such place. Only the browser's own line breaking knows that.
 */
async function layOutAsTv(page: Page, selector: string): Promise<void> {
	await page.evaluate(() => document.fonts.ready);
	await page.locator(selector).evaluate((el) => {
		const css = getComputedStyle(el);
		const ruler = document.createElement('canvas').getContext('2d')!;
		ruler.font = `${css.fontStyle} ${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
		const here = ruler.measureText('M'.repeat(100)).width / 100;
		const tv = (parseFloat(css.fontSize) * 1229) / 2048;
		(el as HTMLElement).style.letterSpacing = `${tv - here}px`;
	});
}

/** How [selector] sits over the address screen's two buttons, once it is laid out as a TV does. */
async function overTheButtons(page: Page, selector: string) {
	await layOutAsTv(page, selector);
	return page.evaluate((hint) => {
		const el = document.querySelector(hint) as HTMLElement;
		const bottom = el.getBoundingClientRect().bottom;
		const height = el.getBoundingClientRect().height;
		const top = (id: string) => document.getElementById(id)!.getBoundingClientRect().top;
		return {
			lines: height / parseFloat(getComputedStyle(el).lineHeight),
			overNext: top('next') - bottom,
			overToggle: top('whole-toggle') - bottom
		};
	}, selector);
}

test('START opens the address screen on NEXT, so no number pad covers the buttons', async ({
	page
}) => {
	await open9(page, page9);
	await page.keyboard.press('Enter'); // START →

	// A text field that takes focus is what asks the WebView for the TV's
	// number pad, and the pad covers both buttons. The mark lands on NEXT
	// instead, so a remote without number keys can reach the whole-address
	// escape with one press down, having dismissed nothing.
	await expect(page.locator('#next')).toBeFocused();
	await expect(page.locator('#last')).not.toBeFocused();

	await page.keyboard.press('ArrowDown');
	await expect(page.locator('#whole-toggle')).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.locator('#prefix')).toBeHidden();
	await expect(page.locator('#last')).toBeFocused();
});

test("a remote's number keys type into the field without the pad", async ({ page }) => {
	await open9(page, page9);
	await page.keyboard.press('Enter'); // START →, the mark on NEXT

	// The number keys must not need the field's focus, which is the same thing
	// that opens the pad: they land in the field wherever the mark is.
	await page.keyboard.press('2');
	await page.keyboard.press('3');
	await expect(page.locator('#last')).toHaveValue('23');
	await expect(page.locator('#next')).toBeFocused();

	// And NEXT still probes what was typed (no bridge here, as on a desktop).
	await page.keyboard.press('Enter');
	await expect(page.locator('#checking')).toContainText('THE APP BRIDGE IS MISSING');
});

test('TYPE THE WHOLE ADDRESS keeps a field to type it in, reachable from the buttons', async ({
	page
}) => {
	await open9(page, page9);
	await page.keyboard.press('Enter'); // START →
	const field = page.locator('#last');
	await expect(field).toBeVisible();
	await expect(page.locator('#prefix')).toBeVisible();

	await page.locator('#whole-toggle').focus();
	await page.keyboard.press('Enter');
	// The prefix and the port go; the field stays and takes the whole address
	// (hidden with them, a Tailscale address had nowhere to be typed).
	await expect(page.locator('#prefix')).toBeHidden();
	await expect(page.locator('#port')).toBeHidden();
	await expect(field).toBeVisible();
	await expect(field).toBeFocused();
	await page.keyboard.type('https://name.ts.net:8443');
	await expect(field).toHaveValue('https://name.ts.net:8443');
	await expect(page.locator('#tv-meta')).toContainText('OVER TAILSCALE');

	// ↑ from the buttons comes back to it.
	await page.locator('#next').focus();
	await page.keyboard.press('ArrowUp');
	await expect(field).toBeFocused();
});

test("the first screen and the not-answering screen keep a friend's WI-FI remedy beside a tailnet install's truth", async ({
	page
}) => {
	await open9(page, page9);

	// The first screen's step 01. A friend's install starts with WI-FI OFF and
	// the six digits only render inside its panel, so the step must still name
	// the switch; a tailnet install has no switch at all, so it must not send
	// anyone to one.
	const step = page.locator('#welcome .steps > div').first();
	await expect(step.locator('.lab')).toHaveText('01 — ON THE COMPUTER');
	await expect(step).toContainText('SETTINGS › 08 — DEVICES');
	await expect(step).toContainText('WI-FI ON');
	await expect(step).toContainText('Tailscale');

	// The not-answering screen's reason 2, where a TV lands when nothing answers: the same
	// two installs fail in different ways, and WI-FI OFF is still one of them.
	const reason = page.locator('#lost .reasons .reason').nth(1);
	await expect(reason.locator('.n')).toHaveText('2');
	await expect(reason).toContainText('WI-FI is off');
	await expect(reason).toContainText('no six digits');
	await expect(reason).toContainText('address changed');
});

test("the first screen's steps end above START, whatever step 01 says", async ({ page }) => {
	await open9(page, page9);
	await page.evaluate(() => document.fonts.ready);

	// The design puts the steps grid at 262 and the action row at 400. A step
	// that wraps to one line more than the grid has room for pushes its bottom
	// border behind START (one copy did: 413.75 against 400), so
	// the grid must end at or above the row, not merely the text inside it.
	const steps = await page.locator('#welcome .steps').boundingBox();
	const actions = await page.locator('#welcome .welcome-actions').boundingBox();
	const start = await page.locator('#start').boundingBox();
	expect(steps).not.toBeNull();
	expect(actions).not.toBeNull();
	expect(start).not.toBeNull();
	expect(steps!.y + steps!.height).toBeLessThanOrEqual(actions!.y);
	expect(steps!.y + steps!.height).toBeLessThanOrEqual(start!.y);
	// And the row itself still ends inside the 540 frame.
	expect(actions!.y + actions!.height).toBeLessThanOrEqual(540);
});

test('a given address in the list is checked without the first screen or the address screen', async ({
	page
}) => {
	await stubServers(page, three, { [ZEN]: { ok: false, hold: true } });
	await open9(page, `${page9}#connect=${encodeURIComponent(ZEN)}`);

	// The app was handed an address it knows, so nobody types one: neither the
	// welcome screen nor the address field is on the way. The checking line
	// names what is being checked, and the probe is out and unanswered.
	await expect(page.locator('#start')).toBeHidden();
	await expect(page.locator('#next')).toBeHidden();
	await expect(page.locator('#connect')).toBeVisible();
	await expect(page.locator('#connect-line')).toContainText('zen.tailnet.ts.net:8443');
	// The step still says which half of pairing this is, so the page has not
	// fallen back to the first screen while the probe is unanswered.
	await expect(page.locator('#step')).toHaveText('PAIR THIS TV · 1 OF 2');
	await expect(page.locator('#start')).toBeHidden();
});

test('a refused address shows the band on the address screen and leaves it usable', async ({
	page
}) => {
	await open9(page, `${page9}#bad=${encodeURIComponent('ftp://zen.local')}`);

	// The activity refused it, so the TV lands on the address screen: the field empty,
	// the band saying nothing was saved, the mark on NEXT.
	await expect(page.locator('#address-form')).toBeVisible();
	await expect(page.locator('#start')).toBeHidden();
	const band = page.locator('#refused');
	await expect(band).toBeVisible();
	await expect(band).toContainText('THAT ADDRESS WAS REFUSED');
	await expect(band).toContainText('NOTHING WAS SAVED');
	await expect(page.locator('#last')).toHaveValue('');
	await expect(page.locator('#next')).toBeFocused();

	// The band ends above the label, and every box ends inside the 540 frame:
	// this is the code screen's with-band rhythm, not sizes invented here.
	const bandBox = await band.boundingBox();
	const labelBox = await page.locator('#address .address-label').boundingBox();
	const fieldBox = await page.locator('#address-form').boundingBox();
	const actionsBox = await page.locator('#address .address-actions').boundingBox();
	const checkingBox = await page.locator('#checking').boundingBox();
	expect(bandBox).not.toBeNull();
	expect(labelBox).not.toBeNull();
	expect(fieldBox).not.toBeNull();
	expect(actionsBox).not.toBeNull();
	expect(checkingBox).not.toBeNull();
	expect(bandBox!.y + bandBox!.height).toBeLessThanOrEqual(labelBox!.y);
	expect(fieldBox!.y + fieldBox!.height).toBeLessThanOrEqual(540);
	expect(actionsBox!.y + actionsBox!.height).toBeLessThanOrEqual(540);
	expect(checkingBox!.y).toBeLessThanOrEqual(540);

	// The hint names every rule the activity refused by, and no other
	// (Address.intentOrigin: the scheme, a host, no userinfo, a port of 1 to
	// 65535). Neither half of the band may be cut off by an ellipsis: not
	// in this browser, and not at a TV's wider monospace, where a hint that
	// fits here can push the first line's NOTHING WAS SAVED out of sight.
	const hint = band.locator('.meta');
	await expect(hint).toHaveText('http(s)://HOST · NO LOGIN · PORT 1–65535');
	for (const half of await band.locator(':scope > div').all()) {
		const cut = await half.evaluate((el) => el.scrollWidth > el.clientWidth);
		expect(cut).toBe(false);
	}
	const room = await band.evaluate((el) => {
		const css = getComputedStyle(el);
		return {
			inner: el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight),
			gap: parseFloat(css.columnGap)
		};
	});
	const firstAtTv = await tvMonoWidth(page, '#refused > div:first-child');
	const hintAtTv = await tvMonoWidth(page, '#refused > .meta');
	expect(firstAtTv + room.gap + hintAtTv).toBeLessThanOrEqual(room.inner);

	// The screen is still the address screen: the whole-address escape works.
	await page.locator('#whole-toggle').click();
	await expect(page.locator('#last')).toBeVisible();
	await page.locator('#last').fill('https://zen.tailnet.ts.net:8443');
	await page.locator('#next').click();
	await expect(page.locator('#checking')).toContainText('THE APP BRIDGE IS MISSING');
});

test("a refused address stops the not-answering screen's retry, so the refusal stays", async ({
	page
}) => {
	// A friend whose LAN probe failed is the case doc/ANDROID.md sends here: the
	// TV is already retrying something nobody answers. It is a server in the
	// list, because that is who the app's own #lost= is for.
	const lan = 'http://192.168.1.99:42143';
	await stubServers(page, [{ origin: lan, name: '', tvName: '', opened: 1 }]);
	await open9(page, `${page9}#lost=${encodeURIComponent(lan)}`);
	// The not-answering screen has no height of its own (its blocks are positioned), so its
	// buttons are what a person can see — and what a stolen screen takes away.
	await expect(page.locator('#retry')).toBeVisible();
	await expect(page.locator('#lost-title')).toContainText('NOTHING ANSWERS');

	await page.evaluate(() => {
		location.hash = '#bad=' + encodeURIComponent('zen.local:42143');
	});
	await expect(page.locator('#refused')).toBeVisible();
	await expect(page.locator('#address-form')).toBeVisible();
	await expect(page.locator('#retry')).toBeHidden();
	const probesWhenRefused = await page.evaluate(() => window.__servers!.probes.length);

	// One retry tick is 5 s. The refusal is a second way onto the address screen, and the
	// timer outlives it unless refused() stops it: the tick would probe the
	// old origin, fail, and replace the refusal with the not-answering screen for it.
	await page.waitForTimeout(5600);
	await expect(page.locator('#refused')).toBeVisible();
	await expect(page.locator('#address-form')).toBeVisible();
	await expect(page.locator('#retry')).toBeHidden();
	const afterRefusal = await page.evaluate(
		(from) => window.__servers!.probes.slice(from),
		probesWhenRefused
	);
	expect(afterRefusal).toEqual([]);
	// The address screen starts clean this way too: nothing is left disabled.
	await expect(page.locator('#next')).toBeEnabled();
	await expect(page.locator('#checking')).toHaveText('');
});

test('a probe a link superseded neither stores nor navigates', async ({ page }) => {
	const bridge = await stubBridge(page, { hold: true });
	await open9(page, page9);
	// Nothing real lives at the typed address; if the superseded answer still
	// wins, its /pair/tv is a request this test must see, not dial.
	await page.route('http://192.168.1.23:42143/**', (route) => route.abort());
	await page.keyboard.press('Enter'); // START → the address screen, the mark on NEXT
	await page.keyboard.press('2');
	await page.keyboard.press('3');
	await page.keyboard.press('Enter'); // NEXT: probes the typed address, held

	const typed = 'http://192.168.1.23:42143';
	await expect.poll(() => page.evaluate(() => window.__bridge!.pending)).toBe(typed);

	// A second launch hands the app another address while that probe is in
	// flight. The question supersedes the typed one, whose answer must be
	// dropped, and it asks nothing of the address it is showing.
	const given = 'https://zen.tailnet.ts.net:8443';
	await page.evaluate((at) => {
		location.hash = '#ask=' + encodeURIComponent(at);
	}, given);
	await expect(page.locator('#already')).toBeVisible();
	await expect(page.locator('#last')).toHaveValue(given);
	expect(await page.evaluate(() => window.__bridge!.probes)).toEqual([typed]);

	// The superseded probe answers. It is true for its own origin, but not for
	// what is on the screen now: storing it would add an address the user
	// walked away from, and leaving for its /pair/tv would drop the question.
	// Both happen before the navigation, so the record is read from this side.
	await page.evaluate((at) => window.__tvProbe?.(at, true), typed);
	await expect(page.locator('#last')).toHaveValue(given);
	expect(bridge.remembered).toEqual([]);
	expect(page.url().startsWith(page9)).toBe(true);
	await expect(page.locator('#already')).toBeVisible();

	// The refusal's way onto the address screen resets what the held probe left
	// behind: NEXT enabled and no CHECKING line.
	await page.evaluate(() => {
		location.hash = '#bad=' + encodeURIComponent('zen.local:42143');
	});
	await expect(page.locator('#refused')).toBeVisible();
	await expect(page.locator('#next')).toBeEnabled();
	await expect(page.locator('#checking')).toHaveText('');
});

for (const shape of ['message', 'legacy'] as const) {
	test(`${shape === 'legacy' ? "the fallback WebView's interface: " : ''}a typed whole address with a path pairs at its origin`, async ({
		page
	}) => {
		await pairsAtOrigin(page, shape);
	});
}

/*
 * The page speaks both shapes: the message transport, and the JavaScript
 * interface the APK falls back to on a WebView without the listener, where
 * the probe's answer is evaluated into `window.tsundokuProbe`.
 */
async function pairsAtOrigin(page: Page, shape: BridgeShape) {
	const bridge = await stubBridge(page, { answer: true, shape });
	// The typed address answers, so the page leaves for its /pair/tv. Abort
	// that request and keep its URL: this test must see where it went, not dial.
	const navigations: string[] = [];
	await page.route('https://zen.tailnet.ts.net:8443/**', (route) => {
		navigations.push(route.request().url());
		return route.abort();
	});
	await open9(page, page9);
	await page.keyboard.press('Enter'); // START → the address screen, the mark on NEXT
	await page.locator('#whole-toggle').focus();
	await page.keyboard.press('Enter'); // TYPE THE WHOLE ADDRESS
	await page.locator('#last').fill('https://zen.tailnet.ts.net:8443/library');
	expect(await page.evaluate(() => window.__tvShape)).toBe(shape);
	await page.locator('#next').click();

	// The field keeps the path; the bridge answers the origin. Comparing the two
	// raw strings would drop the answer, leaving the address screen on CHECKING
	// with NEXT disabled; comparing origins lets the success land.
	await expect.poll(() => bridge.remembered.length).toBeGreaterThan(0);
	expect(bridge.remembered).toContain('https://zen.tailnet.ts.net:8443');
	expect(bridge.remembered).not.toContain('https://zen.tailnet.ts.net:8443/library');
	await expect.poll(() => navigations.length).toBeGreaterThan(0);
	expect(navigations[0]).toBe('https://zen.tailnet.ts.net:8443/pair/tv');
}

test('a whole address typed with its scheme in capitals is probed with one scheme', async ({
	page
}) => {
	// A TV keyboard that capitalises the first letter types Http://. A
	// case-sensitive startsWith on the scheme would put a second http:// in
	// front, so the bridge would be asked about http://HTTP://…, a host named
	// HTTP, and the address screen would say NOTHING ANSWERS about a server that
	// is there.
	await stubBridge(page, { hold: true });
	for (const typed of ['HTTP://Zen.local:42143', 'Http://zen.local:42143']) {
		await open9(page, page9);
		await page.keyboard.press('Enter'); // START → the address screen
		await page.locator('#whole-toggle').focus();
		await page.keyboard.press('Enter'); // TYPE THE WHOLE ADDRESS
		await page.locator('#last').fill(typed);
		await page.locator('#next').click();
		await expect.poll(() => page.evaluate(() => window.__bridge!.probes.length)).toBe(1);
		const probed = await page.evaluate(() => window.__bridge!.probes[0]);
		expect(probed).not.toMatch(/:\/\/https?:\/\//i);
		expect(probed).toBe(typed);
	}
});

test('CHECKING and the lost line strip a scheme typed in capitals, as a lower-case one', async ({
	page
}) => {
	// The address screen's origin() keeps what was typed, capitals included (it
	// tests the scheme without case). Stripping `http://` from the status line
	// with a case-sensitive replace would read `CHECKING HTTP://Zen.local:42143…`
	// where a lower-case address reads its host; the not-answering screen's
	// title strips it the same way.
	const typed = 'HTTP://Zen.local:42143';
	await stubBridge(page, { hold: true });
	await open9(page, page9);
	await page.keyboard.press('Enter'); // START → the address screen
	await page.locator('#whole-toggle').focus();
	await page.keyboard.press('Enter'); // TYPE THE WHOLE ADDRESS
	await page.locator('#last').fill(typed);
	await page.locator('#next').click();

	// The probe is held, so CHECKING is the attempt in hand. The host is shown
	// as typed, without the scheme and without a second one put in front.
	await expect.poll(() => page.evaluate(() => window.__bridge!.pending)).toBe(typed);
	await expect(page.locator('#checking')).toHaveText('CHECKING Zen.local:42143…');

	// The answer is the unreachable one, the way a real bridge answers a probe
	// that found no tsundoku. A failure for the attempt in hand enters the
	// not-answering screen, whose title names the same host, lower-case scheme
	// stripped all the same.
	await page.evaluate((at) => window.__tvProbe?.(at, false), typed);
	await expect(page.locator('#lost-title')).toHaveText('○ NOTHING ANSWERS AT Zen.local:42143');
	await expect(page.locator('#lost-title')).not.toContainText('HTTP://');
});

test('a typed whole address with a query fails at its origin', async ({ page }) => {
	await stubBridge(page);
	await open9(page, page9);
	await page.keyboard.press('Enter'); // START → the address screen
	await page.locator('#whole-toggle').focus();
	await page.keyboard.press('Enter'); // TYPE THE WHOLE ADDRESS
	await page.locator('#last').fill('http://192.168.1.23:42143/?q=1');
	await page.locator('#next').click();

	// A failure is the same identity question as a success: the query is not
	// part of the origin, so the not-answering screen must name the address that
	// was probed, and the answer must not be dropped with NEXT left disabled.
	await expect(page.locator('#retry')).toBeVisible();
	await expect(page.locator('#lost-title')).toContainText('192.168.1.23:42143');
	await expect(page.locator('#lost-title')).not.toContainText('q=1');
	await expect(page.locator('#next')).toBeEnabled();
});

test('a refused address is not replaced by a probe already in flight', async ({ page }) => {
	const bridge = await stubBridge(page, { hold: true });
	await open9(page, page9);
	await page.keyboard.press('Enter'); // START → the address screen, the mark on NEXT
	await page.keyboard.press('2');
	await page.keyboard.press('3');
	await page.keyboard.press('Enter'); // NEXT: the typed probe is held
	const typed = 'http://192.168.1.23:42143';
	await expect.poll(() => page.evaluate(() => window.__bridge!.pending)).toBe(typed);

	// A second launch is refused. The band says nothing was saved; the address
	// screen is back.
	await page.evaluate(() => {
		location.hash = '#bad=' + encodeURIComponent('zen.local:42143');
	});
	await expect(page.locator('#refused')).toBeVisible();
	await expect(page.locator('#address-form')).toBeVisible();

	// The probe sent before the refusal now fails. It is an answer for the
	// attempt the refusal replaced, so its failure must not erase the band and
	// take the screen to the not-answering screen for an address nobody handed in.
	await page.evaluate((at) => window.__tvProbe?.(at, false), typed);
	await page.waitForTimeout(300);
	await expect(page.locator('#refused')).toBeVisible();
	await expect(page.locator('#address-form')).toBeVisible();
	await expect(page.locator('#retry')).toBeHidden();
	await expect(page.locator('#lost')).toBeHidden();
	expect(bridge.remembered).toEqual([]);
});

test('a new attempt after a refusal clears the band and can fail to the not-answering screen', async ({
	page
}) => {
	await stubBridge(page);
	await open9(page, `${page9}#bad=${encodeURIComponent('zen.local:42143')}`);
	await expect(page.locator('#refused')).toBeVisible();

	// The band describes the refused launch, not the attempt the user makes
	// next. If it outlived a new probe, the guard above would drop that probe's
	// failure and leave the address screen with NEXT disabled and no way forward.
	await page.locator('#whole-toggle').click();
	await page.locator('#last').fill('https://zen.tailnet.ts.net:8443/library');
	await page.locator('#next').click();
	await expect(page.locator('#refused')).toBeHidden();
	await expect(page.locator('#retry')).toBeVisible();
	await expect(page.locator('#lost-title')).toContainText('zen.tailnet.ts.net:8443');
	await expect(page.locator('#lost-title')).not.toContainText('library');
});

test('a given address after a refusal that does not answer reaches the not-answering screen', async ({
	page
}) => {
	await stubServers(page, three, { [ZEN]: { ok: false } });
	await open9(page, `${page9}#bad=${encodeURIComponent('ftp://zen.local')}`);
	await expect(page.locator('#refused')).toBeVisible();

	// The third way into the refusal state. `connect()` hides the address
	// screen, and hiding the screen does not hide the band's flag: a guard that
	// read the leftover flag as "a refusal is the current state" would drop this
	// failure, leaving a bare CHECKING line over a hidden screen with nothing a
	// remote could press. A given address owns the band the same way a typed one
	// does.
	await page.evaluate(() => {
		location.hash = '#connect=' + encodeURIComponent('https://zen.tailnet.ts.net:8443');
	});
	await expect(page.locator('#retry')).toBeVisible();
	await expect(page.locator('#connect')).toBeHidden();
	await expect(page.locator('#lost-title')).toContainText('zen.tailnet.ts.net:8443');
	expect(await page.evaluate(() => window.__servers!.remembered)).toEqual([]);
});

test('a link after a refusal still pairs at its origin once CONNECT is pressed', async ({
	page
}) => {
	const bridge = await stubBridge(page, { answer: true });
	// The address answers, so the page leaves for its /pair/tv. Abort that
	// request and keep its URL: this test must see where it went, not dial.
	const navigations: string[] = [];
	await page.route('https://zen.tailnet.ts.net:8443/**', (route) => {
		navigations.push(route.request().url());
		return route.abort();
	});
	await open9(page, `${page9}#bad=${encodeURIComponent('ftp://zen.local')}`);
	await expect(page.locator('#refused')).toBeVisible();

	// Only a *failure* for a superseded attempt is dropped: an address that
	// answers is the current one and still pairs (Decision 9). Pinned here so
	// a later tightening of the guard cannot quietly stop a link from pairing;
	// the CONNECT press in the middle is the only addition.
	await page.evaluate(() => {
		location.hash = '#ask=' + encodeURIComponent('https://zen.tailnet.ts.net:8443');
	});
	await expect(page.locator('#refused')).toBeHidden();
	await page.locator('#next').click();
	await expect.poll(() => navigations.length).toBeGreaterThan(0);
	expect(navigations[0]).toBe('https://zen.tailnet.ts.net:8443/pair/tv');
	expect(bridge.remembered).toContain('https://zen.tailnet.ts.net:8443');
});

// ---- the TV's servers on the app's own screens ----------------------------

type StubServer = {
	origin: string;
	name: string;
	tvName: string;
	opened: number;
	/** THIS PHONE's own library (Servers.kt's LOCAL), which the page keeps apart. */
	local?: boolean;
};
type ServersBridge = {
	list: StubServer[];
	probes: string[];
	opened: string[];
	remembered: string[];
	moved: [string, string][];
	/** Origins whose probe is held until the test answers it (`hold`). */
	held: string[];
};

declare global {
	interface Window {
		__servers?: ServersBridge;
	}
}

const HOME = 'http://192.168.1.23:42143';
const ZEN = 'https://zen.tailnet.ts.net:8443';
const STUDIO = 'http://192.168.1.61:42143';

/**
 * PairingBridge.kt with its server list, as Servers.kt answers it: the one in
 * use first, `shown` the TV's name, else the server's, else the host. `answers`
 * says which origins a probe finds (anything else does not answer), each
 * after its own delay, so answers can land out of order as on a TV. `hold`
 * keeps an answer until the test gives it (`answerHeld`): a case that asserts
 * the state before an answer (CHECKING) must not race a timer for it, which a
 * loaded box loses (the not-answering screen read ANSWERS where CHECKING was
 * due, 1 run in 5 at a load of 36-64).
 */
async function stubServers(
	page: Page,
	list: StubServer[],
	answers: Record<string, { ok: boolean; after?: number; hold?: boolean }> = {}
) {
	await page.addInitScript(
		({ list, answers }) => {
			const state: ServersBridge = {
				list,
				probes: [],
				opened: [],
				remembered: [],
				moved: [],
				held: []
			};
			const clean = (at: string) => {
				try {
					return new URL(at.startsWith('http') ? at : 'http://' + at).origin;
				} catch {
					return at;
				}
			};
			const shown = (s: StubServer) => s.tvName || s.name || s.origin.replace(/^https?:\/\//, '');
			const sorted = () => [...state.list].sort((a, b) => b.opened - a.opened);
			window.__servers = state;
			window.TsundokuTV = {
				tvAddress: () => '192.168.1.31',
				prefix: () => '192.168.1.',
				defaultPort: () => 42143,
				remembered: () => sorted()[0]?.origin ?? '',
				servers: () =>
					JSON.stringify(sorted().map((s, i) => ({ ...s, shown: shown(s), inUse: i === 0 }))),
				remember: (at: string) => {
					state.remembered.push(clean(at));
					if (!state.list.some((s) => s.origin === clean(at)))
						state.list.push({ origin: clean(at), name: '', tvName: '', opened: 0 });
				},
				open: (at: string) => state.opened.push(at),
				rename: (at: string, name: string) => {
					const s = state.list.find((x) => x.origin === at);
					if (s) s.tvName = name.trim();
				},
				move: (from: string, to: string) => {
					state.moved.push([from, clean(to)]);
					// Kept outside the page too: the move is followed by a navigation.
					void (
						window as unknown as { __serversMoved?: (f: string, t: string) => void }
					).__serversMoved?.(from, clean(to));
				},
				probe: (at: string) => {
					const o = clean(at);
					state.probes.push(o);
					const a = answers[o] ?? { ok: false, after: 50 };
					if (a.hold) state.held.push(o);
					else setTimeout(() => window.__tvProbe?.(o, a.ok), a.after ?? 50);
				}
			};
		},
		{ list, answers }
	);
	await withAppBridge(page);
}

/** Answer a probe `stubServers` held, once the page has asked it (`hold`). */
async function answerHeld(page: Page, origin: string, ok: boolean) {
	await expect
		.poll(() => page.evaluate((o) => window.__servers!.held.includes(o), origin))
		.toBe(true);
	await page.evaluate(({ o, ok }) => window.__tvProbe?.(o, ok), { o: origin, ok });
}

const three: StubServer[] = [
	{ origin: HOME, name: 'ZEN-HOME', tvName: 'Living room', opened: 3 },
	{ origin: ZEN, name: 'ZEN', tvName: "Masshiro's", opened: 2 },
	{ origin: STUDIO, name: 'STUDIO-PC', tvName: 'Studio', opened: 1 }
];

test('the not-answering screen with the other servers offered: the others are offered, each probed, OK opening one', async ({
	page
}) => {
	// Studio answers first and Masshiro's later, the reverse of the list's
	// order: each answer must land on its own row. Masshiro's is held until
	// its row has been seen CHECKING.
	await stubServers(page, three, {
		[ZEN]: { ok: true, hold: true },
		[STUDIO]: { ok: false, after: 100 }
	});
	await open9(page, `${page9}#lost=${encodeURIComponent(HOME)}`);
	await expect(page.locator('#lost-title')).toHaveText(
		'○ NOTHING ANSWERS AT LIVING ROOM · 192.168.1.23:42143'
	);
	await expect(page.locator('#others-label')).toBeVisible();
	await expect(page.locator('#others-count')).toHaveText('2');
	const rows = page.locator('#others .srv');
	await expect(rows).toHaveCount(2);
	// Never the one that did not answer, and in the list's order.
	await expect(rows.nth(0)).toContainText("Masshiro's");
	await expect(rows.nth(1)).toContainText('Studio');
	await expect(rows.nth(1).locator('.st')).toHaveText('NO ANSWER');
	await expect(rows.nth(0).locator('.st')).toHaveText('CHECKING');
	await answerHeld(page, ZEN, true);
	await expect(rows.nth(0).locator('.st')).toHaveText('ANSWERS');
	await expect(rows.nth(0).locator('.g')).toHaveText('●');
	await expect(rows.nth(1).locator('.g')).toHaveText('○');
	// An answer for another row is not the attempt's: the not-answering screen
	// stays, for HOME.
	await expect(page.locator('#retry')).toBeVisible();
	expect(await page.evaluate(() => window.__servers!.opened)).toEqual([]);

	// TRY AGAIN keeps the mark; ↑ reaches the others (they are stops, the
	// reasons are not), and OK opens one.
	await expect(page.locator('#retry')).toBeFocused();
	await page.keyboard.press('ArrowUp');
	await expect(rows.nth(1)).toBeFocused();
	await page.keyboard.press('ArrowUp');
	await expect(rows.nth(0)).toBeFocused();
	await page.keyboard.press('Enter');
	expect(await page.evaluate(() => window.__servers!.opened)).toEqual([ZEN]);

	// The design's measurements: the reasons at
	// 48 for 500, the others at 580 for 332, rows 72 high, buttons at 416.
	const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
	const main = await box('main');
	const reasons = await box('#lost .reasons');
	const others = await box('#others');
	expect(reasons.x - main.x).toBe(48);
	expect(reasons.width).toBe(500);
	expect(others.x - main.x).toBe(580);
	expect(others.width).toBe(332);
	expect(others.y - main.y).toBe(200);
	expect((await box('#others .srv')).height).toBe(72);
	// 60 is the rows' least height; a reason that wraps at 500 grows past it,
	// and all three still end above the buttons.
	await expect(page.locator('#lost .reason').first()).toHaveCSS('min-height', '60px');
	const lastReason = await page.locator('#lost .reason').last().boundingBox();
	expect(lastReason!.y + lastReason!.height).toBeLessThan((await box('#retry')).y);
	expect((await box('#retry')).y - main.y).toBe(416);
	expect((await box('#retry')).y + 56 - main.y).toBeLessThanOrEqual(540);
});

test('the not-answering screen with the other servers offered: the 5 s retries keep the mark on another server and its answer', async ({
	page
}) => {
	// HOME never answers, so the 5 s retry fails again and again. A failure
	// for the attempt already on the not-answering screen is a count, not a new
	// screen: rebuilding it would take the mark back to TRY AGAIN, put every row
	// back to CHECKING and probe every other server again, on every tick.
	// Paused, so only runFor moves time: a slow assertion must not add a tick.
	// install() starts a running clock (Playwright's reference: install before
	// navigating and let `Date.now` progress while the page loads, then pause).
	// Under load it has moved past t0 before pauseAt runs, and pauseAt "cannot
	// fast-forward to the past", so a pause at t0 + 1 ms lands in the past on a
	// loaded box. Read the page's own clock and pause a margin of
	// seconds ahead of it, as settings-devices does at install + 30 s.
	const t0 = new Date('2026-11-04T10:00:00Z');
	await page.clock.install({ time: t0 });
	await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 30_000));
	await stubServers(page, three, {
		[ZEN]: { ok: true, after: 300 },
		[STUDIO]: { ok: false, after: 100 }
	});
	// Not open9: the stand-in's replies are timers, and the clock is paused,
	// so the page routes only once runFor lets them land.
	await page.goto(`${page9}#lost=${encodeURIComponent(HOME)}`);
	await page.clock.runFor(1000);
	await expect(page.locator('html[data-routed]')).toHaveCount(1);
	const rows = page.locator('#others .srv');
	await expect(rows.nth(0).locator('.st')).toHaveText('ANSWERS');
	await expect(rows.nth(1).locator('.st')).toHaveText('NO ANSWER');
	await expect(page.locator('#lost-meta')).toContainText('TRIED 0 TIMES');
	await page.keyboard.press('ArrowUp');
	await page.keyboard.press('ArrowUp');
	await expect(rows.nth(0)).toBeFocused();
	// A marker on the node itself: a rebuilt row is another element.
	await rows.nth(0).evaluate((el) => (el.dataset.kept = 'yes'));

	// 5.2 s: the first tick's probe failed at 5.05 s. A rebuilt screen would show
	// the others CHECKING until their own probes answer again (ZEN's at 5.35).
	await page.clock.runFor(4200);
	await expect(page.locator('#lost-meta')).toContainText('TRIED 1 TIME ');
	await expect.soft(rows.nth(0).locator('.st')).toHaveText('ANSWERS', { timeout: 500 });
	await expect.soft(rows.nth(1).locator('.st')).toHaveText('NO ANSWER', { timeout: 500 });
	await page.clock.runFor(5000);
	await expect(page.locator('#lost-meta')).toContainText('TRIED 2 TIMES');
	await page.clock.runFor(1000);

	await expect.soft(page.locator('#others .srv[data-kept="yes"]')).toBeFocused();
	await expect.soft(rows.nth(0)).toContainText("Masshiro's");
	await expect.soft(rows.nth(0).locator('.st')).toHaveText('ANSWERS');
	await expect.soft(rows.nth(1).locator('.st')).toHaveText('NO ANSWER');
	await expect.soft(rows).toHaveCount(2);
	// Soft, so a run against a screen that rebuilds itself names every one it breaks.
	const probes = await page.evaluate(() => window.__servers!.probes);
	// Each other server once, on entering the screen; HOME on each of the two ticks.
	expect.soft(probes.filter((p) => p === ZEN)).toHaveLength(1);
	expect.soft(probes.filter((p) => p === STUDIO)).toHaveLength(1);
	expect.soft(probes.filter((p) => p === HOME)).toHaveLength(2);
	expect(test.info().errors).toEqual([]);
	// The mark still works where it was left.
	await page.keyboard.press('Enter');
	expect(await page.evaluate(() => window.__servers!.opened)).toEqual([ZEN]);
});

test('the not-answering screen with one server lists no others, the reasons full width', async ({
	page
}) => {
	await stubServers(page, [three[0]]);
	await open9(page, `${page9}#lost=${encodeURIComponent(HOME)}`);
	await expect(page.locator('#retry')).toBeVisible();
	await expect(page.locator('#others')).toBeHidden();
	await expect(page.locator('#others-label')).toBeHidden();
	const main = (await page.locator('main').boundingBox())!;
	const reasons = (await page.locator('#lost .reasons').boundingBox())!;
	expect(reasons.width).toBe(960 - 96);
	expect((await page.locator('#retry').boundingBox())!.y - main.y).toBe(392);
});

test('ADD A SERVER is the address screen naming who is here, and BACK returns to the library', async ({
	page
}) => {
	await stubServers(page, three);
	await open9(page, `${page9}#add`);
	await expect(page.locator('#step')).toHaveText('ADD A SERVER · 1 OF 2');
	await expect(page.locator('#address-label')).toHaveText(
		"01 — THE NEW COMPUTER'S ADDRESS · ON ITS SCREEN, UNDER THE CODE"
	);
	await expect(page.locator('#tv-meta')).toContainText(
		"ALREADY HERE: LIVING ROOM, MASSHIRO'S, STUDIO"
	);
	await expect(page.locator('#add-back')).toHaveText(
		"BACK RETURNS TO LIVING ROOM'S LIBRARY · NOTHING THERE CHANGES"
	);
	await expect(page.locator('#next')).toBeFocused();
	// BACK is the page's here: the library in use opens, nothing changes.
	expect(await page.evaluate(() => window.tsundokuBack?.())).toBe(true);
	expect(await page.evaluate(() => window.__servers!.opened)).toEqual([HOME]);
	expect(await page.evaluate(() => window.__servers!.remembered)).toEqual([]);
});

test('ADD A SERVER: an address already in the list opens it instead of pairing', async ({
	page
}) => {
	await stubServers(page, three);
	await open9(page, `${page9}#add`);
	await page.keyboard.press('6');
	await page.keyboard.press('1');
	await page.keyboard.press('Enter'); // NEXT →
	await expect(page.locator('#already')).toHaveText('ALREADY IN SERVERS AS STUDIO · OPENING');
	// The band moves the column down, as every band on the address screen does.
	await expect(page.locator('#address')).toHaveClass(/with-band/);
	await expect.poll(() => page.evaluate(() => window.__servers!.opened)).toEqual([STUDIO]);
	expect(await page.evaluate(() => window.__servers!.probes)).toEqual([]);
	expect(await page.evaluate(() => window.__servers!.remembered)).toEqual([]);
});

test('ADD A SERVER: a new address that answers is added and goes to its pairing', async ({
	page
}) => {
	const fresh = 'http://192.168.1.77:42143';
	await stubServers(page, three, { [fresh]: { ok: true } });
	await open9(page, `${page9}#add`);
	await page.keyboard.press('7');
	await page.keyboard.press('7');
	const nav = page.waitForRequest((r) => r.url().startsWith(fresh));
	await page.keyboard.press('Enter');
	expect((await nav).url()).toBe(fresh + '/pair/tv');
});

test('a given address already in the list opens its library once it answers', async ({ page }) => {
	await stubServers(page, three, { [ZEN]: { ok: true } });
	await open9(page, `${page9}#connect=${encodeURIComponent(ZEN)}`);
	await expect.poll(() => page.evaluate(() => window.__servers!.opened)).toEqual([ZEN]);
	expect(await page.evaluate(() => window.__servers!.remembered)).toEqual([]);
});

test("the not-answering screen's server back opens its library, not its pairing again", async ({
	page
}) => {
	await stubServers(page, three, { [HOME]: { ok: true } });
	await open9(page, `${page9}#lost=${encodeURIComponent(HOME)}`);
	await page.locator('#retry').click();
	await expect.poll(() => page.evaluate(() => window.__servers!.opened)).toContain(HOME);
});

test('CHANGE THE ADDRESS on a server in the list gives that entry its new address', async ({
	page
}) => {
	const moved = 'http://192.168.1.99:42143';
	const moves: [string, string][] = [];
	await page.exposeFunction('__serversMoved', (f: string, t: string) => moves.push([f, t]));
	await stubServers(page, three, { [moved]: { ok: true } });
	await open9(page, `${page9}#lost=${encodeURIComponent(HOME)}`);
	await page.locator('#change').click();
	await expect(page.locator('#address-label')).toHaveText(
		"01 — LIVING ROOM'S NEW ADDRESS · ON ITS SCREEN, UNDER THE CODE"
	);
	await page.keyboard.press('9');
	await page.keyboard.press('9');
	const nav = page.waitForRequest((r) => r.url().startsWith(moved));
	await page.keyboard.press('Enter');
	expect((await nav).url()).toBe(moved + '/pair/tv');
	// Replaced, not added (remember is never called): Servers.move keeps the
	// TV's name for the entry, which ServersTest pins.
	expect(moves).toEqual([[HOME, moved]]);
});

test('after an add, the app says who is still here, OPEN focused', async ({ page }) => {
	await stubServers(page, [three[0], { origin: ZEN, name: 'ZEN', tvName: '', opened: 0 }]);
	await open9(page, `${page9}#added=${encodeURIComponent(ZEN)}`);
	await expect(page.locator('#step')).toHaveText('ADDED · 2 SERVERS');
	await expect(page.locator('#added-lab')).toHaveText(
		'✓ PAIRED WITH ZEN · ZEN.TAILNET.TS.NET:8443'
	);
	await expect(page.locator('#added-title')).toHaveText("ZEN is one of this TV's servers");
	await expect(page.locator('#added-prose')).toContainText('Living room is still here.');
	await expect(page.locator('#added-prose')).toContainText('the name at the top of the library');
	await expect(page.locator('#added-prose')).toContainText('MORE › SERVERS');
	await expect(page.locator('#added-meta')).toHaveText('ZEN IS WHAT THE COMPUTER CALLS ITSELF');
	await expect(page.locator('#added-open')).toHaveText('OPEN ZEN →');
	await expect(page.locator('#added-open')).toBeFocused();
	const main = (await page.locator('main').boundingBox())!;
	expect((await page.locator('.added-head').boundingBox())!.y - main.y).toBe(112);
	expect((await page.locator('#added-open').boundingBox())!.y - main.y).toBe(330);
	await page.keyboard.press('Enter');
	expect(await page.evaluate(() => window.__servers!.opened)).toEqual([ZEN]);
});

test('RENAME from the added screen keeps the name on the TV and comes back to it', async ({
	page
}) => {
	await stubServers(page, [three[0], { origin: ZEN, name: 'ZEN', tvName: '', opened: 0 }]);
	await open9(page, `${page9}#added=${encodeURIComponent(ZEN)}`);
	await page.keyboard.press('ArrowRight');
	await expect(page.locator('#added-rename')).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.locator('#step')).toHaveText('RENAME A SERVER');
	await expect(page.locator('#rename-label')).toHaveText(
		"THIS TV'S NAME FOR ZEN.TAILNET.TS.NET:8443"
	);
	await expect(page.locator('#rename-meta')).toHaveText(
		'THE SERVER CALLS ITSELF ZEN · EMPTY GOES BACK TO THAT · KEPT ON THIS TV ONLY'
	);
	// The field has the mark at once: the keyboard rising is this screen's point.
	await expect(page.locator('#rename-field')).toBeFocused();
	const main = (await page.locator('main').boundingBox())!;
	const field = (await page.locator('#rename-field').boundingBox())!;
	expect(field.y - main.y).toBe(140);
	expect(field.height).toBe(64);
	expect(field.x - main.x).toBe(48);
	expect(field.width).toBe(960 - 96);
	await page.keyboard.type("Masshiro's");
	await page.keyboard.press('Enter');
	await expect(page.locator('#added-title')).toHaveText("Masshiro's is one of this TV's servers");
	expect(await page.evaluate(() => window.__servers!.list[1].tvName)).toBe("Masshiro's");
});

test('RENAME from the library goes back to the library, saved or not', async ({ page }) => {
	await stubServers(page, three);
	await open9(page, `${page9}#rename=${encodeURIComponent(ZEN)}`);
	await expect(page.locator('#rename-field')).toHaveValue("Masshiro's");
	// BACK cancels: nothing is renamed, and the library in use opens.
	expect(await page.evaluate(() => window.tsundokuBack?.())).toBe(true);
	expect(await page.evaluate(() => window.__servers!.opened)).toEqual([HOME]);
	expect(await page.evaluate(() => window.__servers!.list[1].tvName)).toBe("Masshiro's");
	// Emptied and saved, the TV's name goes; the server's own comes back.
	await open9(page, `${page9}#rename=${encodeURIComponent(STUDIO)}`);
	await page.locator('#rename-field').fill('');
	await page.keyboard.press('Enter');
	// The write is a message; the library opens once it is answered.
	await expect.poll(() => page.evaluate(() => window.__servers!.list[2].tvName)).toBe('');
	await expect.poll(() => page.evaluate(() => window.__servers!.opened)).toEqual([HOME, HOME]);
});

test('a page with no list offers no others and no ADD mode', async ({ page }) => {
	// An older bridge has no servers(): stubBridge is that bridge. With no list
	// a #lost= asks, so the not-answering screen is reached the one way such a
	// page still has:
	// an address typed here that does not answer.
	await stubBridge(page);
	await open9(page, page9);
	await page.locator('#start').click();
	await page.locator('#last').fill('23');
	await page.locator('#next').click();
	await expect(page.locator('#retry')).toBeVisible();
	await expect(page.locator('#others')).toBeHidden();
	await expect(page.locator('#lost-title')).toHaveText('○ NOTHING ANSWERS AT 192.168.1.23:42143');
});

// ---- a fragment the page acted on is not taken again by a history step ----

/** A server nobody else in this file pairs, for the replays below. */
const GONE = 'http://192.168.1.88:42143';
/** The launch's token, as `MainActivity.loadAsset` writes it into the URL. */
const TOKEN = '6a1f0c9e-2b7d-4a55-9d1e-3f8c0b2a7e64';

type Across = {
	/** Every origin any document asked the bridge to probe, in order. */
	probes: string[];
	/** Every origin any document stored. */
	remembered: string[];
	/** Every origin any document opened. */
	opened: string[];
	/** Every [from, to] any document moved (CHANGE THE ADDRESS). */
	moved: [string, string][];
	/** origin -> its answer; an origin with none is held until `release`. */
	answers: Map<string, boolean>;
	/**
	 * The oldest probe still held gets this answer, as a slow server finally
	 * does; with [at], the oldest held for that origin, so a retry's probe of
	 * another server held meanwhile is not the one answered.
	 */
	release: (ok: boolean, at?: string) => void;
};

/**
 * PairingBridge.kt as `stubServers` stands it up, but kept on this side of the
 * page, so it outlives each document: a history step loads the pair page
 * again, and the question is what that new document does with the bridge.
 * The list is the activity's (`Servers.kt`), the same in every document, so an
 * address `remember` added stays for the next one and a server `forgetAcross`
 * took out stays out: sessionStorage, because a document has nothing else it
 * can read synchronously, as the page reads `servers()`, that outlives it. A
 * probe is answered asynchronously,
 * as the real bridge answers from its own thread (`PairingBridge.probe`), with
 * the origin alone whatever the field held, and an origin with no answer set
 * is held, as a server that has not answered yet is.
 */
async function stubAcross(
	page: Page,
	list: StubServer[],
	shape: BridgeShape = 'message'
): Promise<Across> {
	const held: { at: string; answer: (ok: boolean) => void }[] = [];
	const across: Across = {
		probes: [],
		remembered: [],
		opened: [],
		moved: [],
		answers: new Map(),
		release: (ok, at) => {
			const i = at === undefined ? 0 : held.findIndex((h) => h.at === at);
			if (i < 0 || !held[i]) throw new Error(`no probe${at ? ` of ${at}` : ''} is being held`);
			held.splice(i, 1)[0].answer(ok);
		}
	};
	await page.exposeFunction('__acrossProbe', (at: string) => {
		across.probes.push(at);
		const ok = across.answers.get(at);
		return ok === undefined ? new Promise<boolean>((answer) => held.push({ at, answer })) : ok;
	});
	await page.exposeFunction('__acrossMove', (from: string, to: string) => {
		across.moved.push([from, to]);
	});
	await page.exposeFunction('__acrossRemember', (at: string) => {
		across.remembered.push(at);
	});
	await page.exposeFunction('__acrossOpen', (at: string) => {
		across.opened.push(at);
	});
	await page.addInitScript((list: StubServer[]) => {
		const w = window as unknown as Record<string, (at: string) => Promise<boolean>>;
		const shown = (s: StubServer) => s.tvName || s.name || s.origin.replace(/^https?:\/\//, '');
		const added = () => JSON.parse(sessionStorage.getItem('added') ?? '[]') as string[];
		window.TsundokuTV = {
			tvAddress: () => '192.168.1.31',
			prefix: () => '192.168.1.',
			defaultPort: () => 42143,
			remembered: () => list[0]?.origin ?? '',
			servers: () =>
				JSON.stringify(
					[...list, ...added().map((origin) => ({ origin, name: '', tvName: '', opened: 0 }))]
						.filter((s) => !sessionStorage.getItem(`forgotten:${s.origin}`))
						.map((s, i) => ({ ...s, shown: shown(s), inUse: i === 0 }))
				),
			remember: (at: string) => {
				sessionStorage.setItem('added', JSON.stringify([...added(), at]));
				void w.__acrossRemember(at);
			},
			open: (at: string) => void w.__acrossOpen(at),
			// Servers.move keeps the entry and its name; nothing here reads the
			// list again after a move, so the record is enough.
			move: (from: string, to: string) => {
				void (w.__acrossMove as unknown as (f: string, t: string) => Promise<void>)(from, to);
			},
			probe: (at: string) =>
				void w.__acrossProbe(at).then((ok) => window.__tvProbe?.(new URL(at).origin, ok))
		};
	}, list);
	await withAppBridge(page, shape);
	// The server's own pages, which the pair page leaves for. A real server
	// answers its /pair/tv; nothing here dials the address.
	await page.route(`${GONE}/**`, (route) =>
		route.fulfill({ contentType: 'text/html', body: '<!doctype html><p>9E</p>' })
	);
	await page.route(`${HOME}/**`, (route) =>
		route.fulfill({ contentType: 'text/html', body: '<!doctype html><p>library</p>' })
	);
	return across;
}

/** MORE › SERVERS › FORGET, as the next document will read the list. */
const forgetAcross = (page: Page, origin: string) =>
	page.evaluate((o) => sessionStorage.setItem(`forgotten:${o}`, '1'), origin);

/**
 * A page's own history.back(), scheduled so `evaluate` has returned first: the
 * step tears this document down, and one taken inside the evaluate can destroy
 * its context before the answer comes back (seen red under load).
 */
const stepBack = (page: Page) =>
	page.evaluate(() => {
		setTimeout(() => history.back(), 0);
	});

/**
 * A page's own history.forward(), scheduled as `stepBack` is and for the same
 * reason: the step can bring another document, and one taken inside the
 * evaluate can destroy its context before the answer comes back.
 */
const stepForward = (page: Page) =>
	page.evaluate(() => {
		setTimeout(() => history.forward(), 0);
	});

test('a given address leaves its entry without the fragment once it is checked, the token kept', async ({
	page
}) => {
	await stubAcross(page, three);
	await open9(page, `${page9}?t=${TOKEN}#connect=${encodeURIComponent(HOME)}`);
	await expect(page.locator('#connect')).toBeVisible();
	await expect(page.locator('#connect-line')).toContainText('192.168.1.23:42143');
	// The entry no longer says connect=, so nothing that loads it again can
	// act on it; the query is the launch's token, which the asset guard
	// requires (BridgeGuard.carriesAssetToken), so it must survive.
	expect(await page.evaluate(() => location.hash)).toBe('');
	expect(await page.evaluate(() => location.search)).toBe(`?t=${TOKEN}`);
	expect(page.url()).toBe(`${page9}?t=${TOKEN}`);
});

// Both shapes of the bridge: the step is the page's own, whichever one it
// speaks, and a page from before the entry was replaced spoke only the old.
for (const shape of ['message', 'legacy'] as const) {
	test(`a given address replaces its entry rather than adding one: back leaves the page, and forward checks nothing again (${shape} bridge)`, async ({
		page
	}) => {
		const across = await stubAcross(page, three, shape);
		// A page of the WebView's own before the pair page, so a step back has
		// somewhere to go that is not the pair page.
		await page.goto(`${HOME}/`);
		await expect(page.locator('p')).toHaveText('library');
		// No answer is set for HOME, so its probe is held and the page stays on
		// the check: nothing navigates but the steps below. No key is pressed, so
		// the check showing is wait enough (and a page from before the entry was
		// replaced, which this case is run against, has no data-routed to wait on).
		await page.goto(`${page9}?t=${TOKEN}#connect=${encodeURIComponent(HOME)}`);
		await expect(page.locator('#connect')).toBeVisible();
		await expect.poll(() => across.probes).toEqual([HOME]);

		// One step back leaves the pair page. An entry added beside the given one
		// (a push where a replace belongs) would keep this step inside the
		// document, on the #connect= entry.
		await stepBack(page);
		await expect(page).toHaveURL(`${HOME}/`);
		await expect(page.locator('p')).toHaveText('library');

		// One step forward is the pair page's entry as it was left: the token, no
		// fragment, the first screen, and no second check. An entry that kept its
		// #connect= would come back as one and check the address again.
		await stepForward(page);
		await expect(page).toHaveURL(`${page9}?t=${TOKEN}`);
		await expect(page.locator('#start')).toBeVisible();
		await expect(page.locator('#connect')).toBeHidden();
		expect(page.url()).toBe(`${page9}?t=${TOKEN}`);
		expect(across.probes).toEqual([HOME]);
		expect(across.remembered).toEqual([]);
	});
}

test('a history step into an old #connect= entry checks nothing again', async ({ page }) => {
	const across = await stubAcross(page, three);
	across.answers.set(HOME, true);
	await open9(page, `${page9}?t=${TOKEN}#connect=${encodeURIComponent(HOME)}`);
	// The first visit opens the server in the list, and the WebView leaves
	// for it (the stub's open() does not navigate, so this test does).
	await expect.poll(() => across.opened).toEqual([HOME]);
	expect(across.probes).toEqual([HOME]);
	await page.goto(`${HOME}/`);

	// Any page the WebView shows can step back into the pair page's entry,
	// which carries the app's own token.
	await stepBack(page);
	await page.waitForURL(`${page9}?t=${TOKEN}`);
	// The entry is the pair page with no fragment in it: the first screen, and
	// nothing checked.
	await expect(page.locator('#start')).toBeVisible();
	await expect(page.locator('#connect')).toBeHidden();
	expect(across.probes).toEqual([HOME]);
	expect(across.opened).toEqual([HOME]);
	expect(across.remembered).toEqual([]);
	expect(page.url()).toBe(`${page9}?t=${TOKEN}`);
});

test('a history step into an old #lost= entry does not bring a forgotten server back', async ({
	page
}) => {
	const across = await stubAcross(page, [
		...three,
		{ origin: GONE, name: '', tvName: '', opened: 0 }
	]);
	// The not-answering screen for a server that does not answer, then nobody
	// waits on it: the user forgets it, and another server opens (an app load,
	// which leaves a history entry of its own).
	across.answers.set(GONE, false);
	await open9(page, `${page9}?t=${TOKEN}#lost=${encodeURIComponent(GONE)}`);
	await expect(page.locator('#lost-title')).toContainText('192.168.1.88:42143');
	expect(await page.evaluate(() => location.hash)).toBe('');
	expect(page.url()).toBe(`${page9}?t=${TOKEN}`);
	await forgetAcross(page, GONE);
	await page.goto(`${HOME}/`);

	// It answers now, and it has been forgotten. The entry lost its fragment, so
	// a step back into it is the first screen: neither the not-answering screen
	// nor the question a replayed #lost= would now put up for an address the
	// list no longer holds.
	across.answers.set(GONE, true);
	await stepBack(page);
	await page.waitForURL(`${page9}?t=${TOKEN}`);
	await expect(page.locator('#start')).toBeVisible();
	await expect(page.locator('#lost')).toBeHidden();
	expect(across.remembered).toEqual([]);
	expect(across.probes.filter((at) => at === GONE)).toEqual([]);
});

test('a second launch with the same address is taken again once the first has cleared its fragment', async ({
	page
}) => {
	const across = await stubAcross(page, three);
	await open9(page, `${page9}?t=${TOKEN}#connect=${encodeURIComponent(HOME)}`);
	await expect(page.locator('#connect')).toBeVisible();
	await expect.poll(() => across.probes).toEqual([HOME]);
	// A singleTask app started again with the same address: MainActivity's
	// loadAsset sets the same fragment on this same document. The entry
	// has none now, so it is a change, and the address is checked again.
	await page.evaluate((at) => {
		location.hash = '#connect=' + encodeURIComponent(at);
	}, HOME);
	await expect.poll(() => across.probes).toEqual([HOME, HOME]);
	await expect(page.locator('#connect')).toBeVisible();
	expect(await page.evaluate(() => location.hash)).toBe('');
	expect(await page.evaluate(() => location.search)).toBe(`?t=${TOKEN}`);
});

// ---- an address that arrived by a link waits for the user -------------------

/** Everything the page has asked the bridge, read at once. */
const asked = (page: Page) =>
	page.evaluate(() => ({
		probes: window.__bridge!.probes,
		remembered: window.__bridge!.remembered
	}));

/**
 * The address a link hands over, and the /pair/tv it leaves for, aborted.
 * [origin] is another address the page may leave for (a typed one), recorded
 * the same way instead of leaving the page.
 */
const LINKED = 'https://library.example.com:8443';
async function holdPairing(page: Page, origin: string = LINKED) {
	const navigations: string[] = [];
	await page.route(`${origin}/**`, (route) => {
		navigations.push(route.request().url());
		return route.abort();
	});
	return navigations;
}

test('a link shows its address and stores nothing until CONNECT, then once', async ({ page }) => {
	const bridge = await stubBridge(page, { answer: true });
	const navigations = await holdPairing(page);
	await open9(page, `${page9}?t=${TOKEN}#ask=${encodeURIComponent(LINKED)}`);

	// The address screen, the field filled, saying where the address came from.
	await expect(page.locator('#next')).toBeVisible();
	await expect(page.locator('#last')).toHaveValue(LINKED);
	await expect(page.locator('#already-line')).toContainText('CAME FROM A LINK');
	await expect(page.locator('#already-line')).toContainText('PRESS CONNECT');
	await expect(page.locator('#next')).toHaveText('CONNECT →');
	await expect(page.locator('#tv-meta')).toContainText(LINKED);

	// Neither asked nor stored, and the screen is settled, so this is not a
	// read taken before the page got round to it.
	expect(await asked(page)).toEqual({ probes: [], remembered: [] });
	expect(bridge.remembered).toEqual([]);

	// A link is opened by a press, so the mark is not on the answer: OK now
	// would be the stray one. CONNECT is one step up.
	await expect(page.locator('#whole-toggle')).toBeFocused();
	await page.keyboard.press('ArrowUp');
	await expect(page.locator('#next')).toBeFocused();
	await page.keyboard.press('Enter');

	await expect.poll(() => navigations.length).toBeGreaterThan(0);
	expect(navigations[0]).toBe(`${LINKED}/pair/tv`);
	expect(bridge.remembered).toEqual([LINKED]);
});

test('the stray OK a link was opened with does not answer the question', async ({ page }) => {
	const bridge = await stubBridge(page, { answer: true });
	await holdPairing(page);
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	await expect(page.locator('#whole-toggle')).toBeFocused();

	await page.keyboard.press('Enter');

	// The way out: the address screen as START leaves it, with nothing of the
	// link in it.
	await expect(page.locator('#already')).toBeHidden();
	await expect(page.locator('#last')).toHaveValue('');
	await expect(page.locator('#next')).toHaveText('NEXT →');
	await expect(page.locator('#prefix')).toBeVisible();
	await expect(page.locator('#address-label')).toContainText('ON ITS SCREEN');
	expect(await asked(page)).toEqual({ probes: [], remembered: [] });
	expect(bridge.remembered).toEqual([]);
});

test('a #connect= for an address not in the list asks, whoever wrote it', async ({ page }) => {
	const bridge = await stubBridge(page, { answer: true });
	await holdPairing(page);
	await open9(page, `${page9}#connect=${encodeURIComponent(LINKED)}`);
	await expect(page.locator('#last')).toHaveValue(LINKED);
	await expect(page.locator('#already')).toBeVisible();
	await expect(page.locator('#connect')).toBeHidden();
	expect(await asked(page)).toEqual({ probes: [], remembered: [] });
	expect(bridge.remembered).toEqual([]);
});

test('an #ask= that is not http(s) is refused, and nothing is asked', async ({ page }) => {
	await stubBridge(page, { answer: true });
	await open9(page, `${page9}#ask=${encodeURIComponent('javascript:alert(1)')}`);
	await expect(page.locator('#refused')).toBeVisible();
	await expect(page.locator('#already')).toBeHidden();
	await expect(page.locator('#last')).toHaveValue('');
	expect(await asked(page)).toEqual({ probes: [], remembered: [] });
});

test('a link leaves its entry without the fragment, and a history step shows the first screen', async ({
	page
}) => {
	const across = await stubAcross(page, three);
	await open9(page, `${page9}?t=${TOKEN}#ask=${encodeURIComponent(GONE)}`);
	await expect(page.locator('#last')).toHaveValue(GONE);
	expect(await page.evaluate(() => location.hash)).toBe('');
	expect(page.url()).toBe(`${page9}?t=${TOKEN}`);

	// The user went elsewhere without answering. Any page the WebView shows
	// can step back here, and the entry must not put the question up again.
	await page.goto(`${HOME}/`);
	await stepBack(page);
	await page.waitForURL(`${page9}?t=${TOKEN}`);
	await expect(page.locator('#start')).toBeVisible();
	await expect(page.locator('#already')).toBeHidden();
	expect(across.probes).toEqual([]);
	expect(across.remembered).toEqual([]);
});

test('a second link with the same address asks again; one with another replaces it', async ({
	page
}) => {
	const across = await stubAcross(page, three);
	await open9(page, `${page9}?t=${TOKEN}#ask=${encodeURIComponent(GONE)}`);
	await expect(page.locator('#last')).toHaveValue(GONE);

	// The user cleared the field; the same link again is a fragment change,
	// because the first left the entry without one, so the question returns.
	await page.locator('#last').fill('');
	await page.evaluate((at) => {
		location.hash = '#ask=' + encodeURIComponent(at);
	}, GONE);
	await expect(page.locator('#last')).toHaveValue(GONE);

	await page.evaluate((at) => {
		location.hash = '#ask=' + encodeURIComponent(at);
	}, LINKED);
	await expect(page.locator('#last')).toHaveValue(LINKED);
	await expect(page.locator('#tv-meta')).toContainText(LINKED);
	expect(across.probes).toEqual([]);
	expect(across.remembered).toEqual([]);
});

test('a second link while CONNECT is checking drops the first answer', async ({ page }) => {
	const bridge = await stubBridge(page, { hold: true });
	await holdPairing(page);
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	await page.locator('#next').click();
	await expect.poll(() => page.evaluate(() => window.__bridge!.pending)).toBe(LINKED);
	await expect(page.locator('#next')).toBeDisabled();

	await page.evaluate((at) => {
		location.hash = '#ask=' + encodeURIComponent(at);
	}, ZEN);
	await expect(page.locator('#last')).toHaveValue(ZEN);
	await expect(page.locator('#next')).toBeEnabled();

	// The press was for the address that has gone from the screen.
	await page.evaluate((at) => window.__tvProbe?.(at, true), LINKED);
	await expect(page.locator('#last')).toHaveValue(ZEN);
	expect(bridge.remembered).toEqual([]);
	expect(page.url().startsWith(page9)).toBe(true);
});

test('leaving the question while CONNECT is checking drops its answer', async ({ page }) => {
	const bridge = await stubBridge(page, { hold: true });
	await holdPairing(page);
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	await page.locator('#next').click();
	await expect.poll(() => page.evaluate(() => window.__bridge!.pending)).toBe(LINKED);

	await page.locator('#whole-toggle').click();
	await expect(page.locator('#already')).toBeHidden();
	await page.evaluate((at) => window.__tvProbe?.(at, true), LINKED);
	await expect(page.locator('#next')).toBeVisible();
	await expect(page.locator('#last')).toHaveValue('');
	expect(bridge.remembered).toEqual([]);
	expect(page.url().startsWith(page9)).toBe(true);
});

test('CONNECT is not swallowed by a late answer for the same address', async ({ page }) => {
	const bridge = await stubBridge(page, { hold: true });
	await holdPairing(page);
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	await page.locator('#next').click();
	await expect.poll(() => page.evaluate(() => window.__bridge!.pending)).toBe(LINKED);

	// The link again, before its first probe answered: that answer is dropped,
	// and it leaves the origin in the page's 2 s window on its way.
	await page.evaluate((at) => {
		location.hash = '#ask=' + encodeURIComponent(at);
	}, LINKED);
	await expect(page.locator('#next')).toBeEnabled();
	await page.evaluate((at) => window.__tvProbe?.(at, true), LINKED);
	expect(bridge.remembered).toEqual([]);

	// Inside that window, the user answers. Dropping this answer too would
	// leave CHECKING up and CONNECT disabled for good.
	await page.locator('#next').click();
	await expect.poll(() => page.evaluate(() => window.__bridge!.probes.length)).toBe(2);
	await page.evaluate((at) => window.__tvProbe?.(at, true), LINKED);
	await expect.poll(() => bridge.remembered).toEqual([LINKED]);
});

test('CONNECT pressed twice asks once and stores once', async ({ page }) => {
	const bridge = await stubBridge(page, { hold: true });
	await holdPairing(page);
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	await page.locator('#next').click();
	await expect.poll(() => page.evaluate(() => window.__bridge!.pending)).toBe(LINKED);

	// While it is checked the question's band stays up, and the column under it.
	await expect(page.locator('#already')).toBeVisible();
	const bandEnd = await page
		.locator('#already')
		.evaluate((el) => el.getBoundingClientRect().bottom);
	const labelTop = await page
		.locator('.address-label')
		.evaluate((el) => el.getBoundingClientRect().top);
	expect(labelTop).toBeGreaterThanOrEqual(bandEnd);

	// The button is disabled, so the second press is Enter in the field, which
	// the form's submit takes whether or not CONNECT can be clicked.
	await page.locator('#last').press('Enter');
	expect(await page.evaluate(() => window.__bridge!.probes)).toEqual([LINKED]);
	await page.evaluate((at) => window.__tvProbe?.(at, true), LINKED);
	await expect.poll(() => bridge.remembered).toEqual([LINKED]);
});

test('CONNECT to an address that does not answer reaches the not-answering screen and stores nothing yet', async ({
	page
}) => {
	const bridge = await stubBridge(page, { hold: true });
	await holdPairing(page);
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	await page.locator('#next').click();
	await expect.poll(() => page.evaluate(() => window.__bridge!.pending)).toBe(LINKED);
	await page.evaluate((at) => window.__tvProbe?.(at, false), LINKED);

	await expect(page.locator('#retry')).toBeVisible();
	await expect(page.locator('#lost-title')).toContainText('library.example.com:8443');
	expect(bridge.remembered).toEqual([]);

	// The not-answering screen's own TRY AGAIN, past the page's 2 s window: the
	// user pressed CONNECT for this address, so its answering now is what was
	// asked for.
	await page.waitForTimeout(2100);
	await page.locator('#retry').click();
	await page.evaluate((at) => window.__tvProbe?.(at, true), LINKED);
	await expect.poll(() => bridge.remembered).toEqual([LINKED]);
});

test('a refusal over the question leaves the address screen as it was, not half a question', async ({
	page
}) => {
	await stubBridge(page, { answer: true });
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	await expect(page.locator('#already')).toBeVisible();
	await page.evaluate(() => {
		location.hash = '#bad=' + encodeURIComponent('ftp://zen.local');
	});
	await expect(page.locator('#refused')).toBeVisible();
	await expect(page.locator('#already')).toBeHidden();
	await expect(page.locator('#last')).toHaveValue('');
	await expect(page.locator('#next')).toHaveText('NEXT →');
	await expect(page.locator('#prefix')).toBeVisible();
	await expect(page.locator('#address-label')).toContainText('ON ITS SCREEN');
});

test('a link to a server the list gained meanwhile opens it and stores nothing', async ({
	page
}) => {
	await stubServers(page, three, { [ZEN]: { ok: true } });
	await open9(page, `${page9}#ask=${encodeURIComponent(ZEN)}`);
	await expect(page.locator('#last')).toHaveValue(ZEN);
	await page.locator('#next').click();
	await expect.poll(() => page.evaluate(() => window.__servers!.opened)).toEqual([ZEN]);
	expect(await page.evaluate(() => window.__servers!.remembered)).toEqual([]);
});

test('BACK from the question returns to the library and saves nothing', async ({ page }) => {
	await stubServers(page, three);
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	await expect(page.locator('#already')).toBeVisible();
	const backed = await page.evaluate(() =>
		(window as unknown as { tsundokuBack: () => boolean }).tsundokuBack()
	);
	expect(backed).toBe(true);
	expect(await page.evaluate(() => window.__servers!.opened)).toEqual([HOME]);
	expect(await page.evaluate(() => window.__servers!.remembered)).toEqual([]);
	expect(await page.evaluate(() => window.__servers!.probes)).toEqual([]);
});

test("BACK from the question with no server left is the app's to take", async ({ page }) => {
	await stubServers(page, []);
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	await expect(page.locator('#already')).toBeVisible();
	expect(
		await page.evaluate(() => (window as unknown as { tsundokuBack: () => boolean }).tsundokuBack())
	).toBe(false);
	expect(await page.evaluate(() => window.__servers!.remembered)).toEqual([]);
});

const pressBack = (page: Page) =>
	page.evaluate(() => (window as unknown as { tsundokuBack: () => boolean }).tsundokuBack());

/*
 * BACK asks the app to open the library, which is a loadUrl: this document runs
 * on until that navigation commits, and a slow library leaves the probe's whole
 * 6 s for an answer to land in. So `open()` here records and stays, as the real
 * document does, and the probe is held until BACK has been pressed. With no
 * server BACK is the app's (`false`): that first press only toasts
 * and this page stays up, and the answer must be dropped all the same, because
 * the screen said BACK leaves without saving. The cases after this loop go on
 * from there, to what the user can still do on the page that stayed.
 */
for (const { where, list, backed, opened } of [
	{ where: 'with a server in use', list: three, backed: true, opened: [HOME] },
	{ where: 'with no server left', list: [], backed: false, opened: [] }
])
	for (const ok of [true, false])
		test(`BACK while CONNECT is checking, ${where}: a late ${ok ? 'answer' : 'failure'} saves and moves nothing`, async ({
			page
		}) => {
			const across = await stubAcross(page, list);
			const navigations = await holdPairing(page);
			await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
			await page.locator('#next').click();
			await expect.poll(() => across.probes).toEqual([LINKED]);
			await expect(page.locator('#checking')).toContainText('CHECKING library.example.com:8443');

			expect(await pressBack(page)).toBe(backed);
			await expect.poll(() => across.opened).toEqual(opened);

			await page.evaluate(({ at, ok }) => window.__tvProbe?.(at, ok), { at: LINKED, ok });
			// Time for anything that answer started: a navigation destroys this
			// context, and what it stored and where it went are read below.
			await page.evaluate(() => new Promise((done) => setTimeout(done, 200))).catch(() => {});
			expect(across.remembered).toEqual([]);
			expect(navigations).toEqual([]);
			expect(page.url().startsWith(page9)).toBe(true);
			await expect(page.locator('#retry')).toBeHidden();
			expect(across.probes).toEqual([LINKED]);
		});

// ---- a BACK that does not end the app leaves the page standing --------------

type Counted = { __answered: string[]; __tvProbe: (at: string, ok: boolean) => void };

/**
 * Counted where the app's answers reach the page (the stand-in delivers each
 * push to the page's listener at once), so "nothing changed" cannot pass on a
 * page that was never told. Each answer's origin is kept, for a case where
 * other servers' answers land too.
 */
const countAnswers = (page: Page) =>
	page.evaluate(() => {
		const w = window as unknown as Counted;
		const real = w.__tvProbe;
		w.__answered = [];
		w.__tvProbe = (at, ok) => {
			w.__answered.push(at);
			real(at, ok);
		};
	});

/**
 * The question with CONNECT pressed and its probe held, and no server to go
 * back to: a fresh TV or phone that opened a link. [typed] is the user's
 * correction of the field, which keeps a path and capitals where the bridge's
 * answer never does (`PairingBridge.probe` hands back `Address.originOf`).
 */
async function checkingWithNoServer(page: Page, typed?: string) {
	const across = await stubAcross(page, []);
	const navigations = await holdPairing(page);
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	if (typed) await page.locator('#last').fill(typed);
	await page.locator('#next').click();
	await expect.poll(() => across.probes).toEqual([typed ?? LINKED]);
	await expect(page.locator('#checking')).toContainText('CHECKING ');
	await expect(page.locator('#next')).toBeDisabled();
	await countAnswers(page);
	return { across, navigations };
}

const answersLanded = (page: Page) =>
	page.evaluate(() => (window as unknown as Counted).__answered.length);
/** How many of the answers that landed were for [at]. */
const answersFor = (page: Page, at: string) =>
	page.evaluate((o) => (window as unknown as Counted).__answered.filter((a) => a === o).length, at);

/** Time for anything an answer started: its write and its navigation are read next. */
const settleAnswer = (page: Page) =>
	page.evaluate(() => new Promise((done) => setTimeout(done, 200))).catch(() => {});

/** The question as it was before CONNECT, with nothing stored and nowhere gone. */
async function expectQuestionBack(page: Page, across: Across, navigations: string[]) {
	await expect(page.locator('#next')).toBeEnabled();
	await expect(page.locator('#next')).toHaveText('CONNECT →');
	await expect(page.locator('#checking')).toHaveText('');
	await expect(page.locator('#already')).toBeVisible();
	expect(across.remembered).toEqual([]);
	expect(across.opened).toEqual([]);
	expect(navigations).toEqual([]);
	expect(page.url().startsWith(page9)).toBe(true);
}

/** CONNECT by the remote's own key, the way the mark presses it. */
async function connectByRemote(page: Page) {
	await page.locator('#next').focus();
	await expect(page.locator('#next')).toBeFocused();
	await page.keyboard.press('Enter');
}

for (const ok of [true, false])
	test(`BACK while CONNECT is checking, no server: the question comes back, a late ${ok ? 'answer' : 'failure'} changes nothing, and CONNECT works again`, async ({
		page
	}) => {
		const { across, navigations } = await checkingWithNoServer(page);

		expect(await pressBack(page)).toBe(false);
		await expectQuestionBack(page, across, navigations);

		across.release(ok);
		await expect.poll(() => answersLanded(page)).toBe(1);
		await settleAnswer(page);
		await expectQuestionBack(page, across, navigations);
		await expect(page.locator('#retry')).toBeHidden();
		expect(across.probes).toEqual([LINKED]);

		// Inside the page's 2 s window for that answer, on purpose.
		await connectByRemote(page);
		await expect.poll(() => across.probes).toEqual([LINKED, LINKED]);
		await expect(page.locator('#next')).toBeDisabled();
		await expect(page.locator('#checking')).toContainText('CHECKING library.example.com:8443');

		across.release(true);
		await expect.poll(() => across.remembered).toEqual([LINKED]);
		await expect.poll(() => navigations).toEqual([`${LINKED}/pair/tv`]);
		await settleAnswer(page);
		expect(across.remembered).toEqual([LINKED]);
	});

test('BACK while CONNECT is checking, no server: a late answer landing after the second CONNECT pairs once', async ({
	page
}) => {
	const { across, navigations } = await checkingWithNoServer(page);
	expect(await pressBack(page)).toBe(false);
	await connectByRemote(page);
	await expect.poll(() => across.probes).toEqual([LINKED, LINKED]);

	// The first attempt's answer, for the address now being asked about: it is
	// as true for this CONNECT as for the one it was asked for.
	across.release(true);
	await expect.poll(() => across.remembered).toEqual([LINKED]);
	await expect.poll(() => navigations).toEqual([`${LINKED}/pair/tv`]);

	// The second CONNECT's answer has no document left to land in: this one
	// went for /pair/tv, and that is why it is stored once.
	across.release(true);
	await settleAnswer(page);
	expect(across.remembered).toEqual([LINKED]);
	expect(navigations).toEqual([`${LINKED}/pair/tv`]);
});

test('BACK while CONNECT is checking, no server: a late failure landing after the second CONNECT reaches the not-answering screen, whose retry still pairs', async ({
	page
}) => {
	const { across, navigations } = await checkingWithNoServer(page);
	expect(await pressBack(page)).toBe(false);
	await connectByRemote(page);
	await expect.poll(() => across.probes).toEqual([LINKED, LINKED]);

	across.release(false);
	await expect(page.locator('#retry')).toBeVisible();
	expect(across.remembered).toEqual([]);

	// The second CONNECT's own answer, inside the 2 s window: the page has
	// already said what it knows, and the not-answering screen's retry is what
	// asks again.
	across.release(true);
	await expect.poll(() => answersLanded(page)).toBe(2);
	await settleAnswer(page);
	expect(across.remembered).toEqual([]);
	await expect(page.locator('#retry')).toBeVisible();

	await expect.poll(() => across.probes.length, { timeout: 9000 }).toBe(3);
	across.release(true);
	await expect.poll(() => across.remembered).toEqual([LINKED]);
	await expect.poll(() => navigations).toEqual([`${LINKED}/pair/tv`]);
});

test('BACK again on the question it put back answers false and changes nothing', async ({
	page
}) => {
	const { across, navigations } = await checkingWithNoServer(page);
	expect(await pressBack(page)).toBe(false);
	await expectQuestionBack(page, across, navigations);

	expect(await pressBack(page)).toBe(false);
	await expectQuestionBack(page, across, navigations);
	await expect(page.locator('#last')).toHaveValue(LINKED);

	across.release(true);
	await expect.poll(() => answersLanded(page)).toBe(1);
	expect(await pressBack(page)).toBe(false);
	await settleAnswer(page);
	await expectQuestionBack(page, across, navigations);
	expect(across.probes).toEqual([LINKED]);
});

for (const typed of [`${LINKED}/shelf`, 'HTTPS://Library.Example.com:8443'])
	test(`a late answer does not swallow the next CONNECT when the user corrected the field to ${typed}`, async ({
		page
	}) => {
		const { across, navigations } = await checkingWithNoServer(page, typed);
		expect(await pressBack(page)).toBe(false);
		across.release(true);
		await expect.poll(() => answersLanded(page)).toBe(1);
		await expectQuestionBack(page, across, navigations);

		await connectByRemote(page);
		await expect.poll(() => across.probes).toEqual([typed, typed]);
		across.release(true);
		await expect.poll(() => across.remembered).toEqual([LINKED]);
		await expect.poll(() => navigations).toEqual([`${LINKED}/pair/tv`]);
	});

/** An address a link asks about, for the cases where the field is changed under the question. */
const ASKED = 'https://zen.example.com:8443';

/** The question's meta line as drawn: its first line's text, and the shape of its nodes. */
const askedLine = (page: Page) =>
	page.locator('#tv-meta').evaluate((el) => ({
		first: el.firstChild?.nodeName === '#text' ? el.firstChild.textContent : null,
		nodes: [...el.childNodes].map((n) => n.nodeName),
		last: el.lastChild?.textContent ?? null
	}));

const shownAs = (first: string) => ({
	first,
	nodes: ['#text', 'BR', '#text'],
	last: 'BACK LEAVES WITHOUT SAVING IT'
});

test("a remote's number key on the question changes the line that shows the address, and CONNECT checks what it shows", async ({
	page
}) => {
	const across = await stubAcross(page, []);
	await open9(page, `${page9}#ask=${encodeURIComponent(ASKED)}`);
	// Where ask() leaves the mark: off the field, so the number key is the
	// global handler's, which writes the field from script (no input event).
	await expect(page.locator('#whole-toggle')).toBeFocused();
	expect(await askedLine(page)).toEqual(shownAs(ASKED));

	await page.keyboard.press('5');
	await expect(page.locator('#last')).toHaveValue(`${ASKED}5`);
	await expect.poll(() => askedLine(page)).toEqual(shownAs(`${ASKED}5`));

	await connectByRemote(page);
	await expect.poll(() => across.probes).toEqual([`${ASKED}5`]);
	await expect(page.locator('#checking')).toHaveText('CHECKING zen.example.com:84435…');
});

test('typing into the field on the question changes the line that shows the address, and CONNECT checks what it shows', async ({
	page
}) => {
	const across = await stubAcross(page, []);
	await open9(page, `${page9}#ask=${encodeURIComponent(ASKED)}`);
	await expect(page.locator('#whole-toggle')).toBeFocused();
	// The mark on the field: keys go to it, and every change is an input event.
	await page.locator('#last').focus();
	await page.keyboard.press('End');
	await page.keyboard.press('Backspace');
	await expect(page.locator('#last')).toHaveValue('https://zen.example.com:844');
	await expect.poll(() => askedLine(page)).toEqual(shownAs('https://zen.example.com:844'));
	await page.keyboard.type('0');
	await expect(page.locator('#last')).toHaveValue('https://zen.example.com:8440');
	await expect.poll(() => askedLine(page)).toEqual(shownAs('https://zen.example.com:8440'));

	await connectByRemote(page);
	await expect.poll(() => across.probes).toEqual(['https://zen.example.com:8440']);
});

test('with the remote throughout, the mark goes back to CONNECT and OK presses it again', async ({
	page
}) => {
	const across = await stubAcross(page, []);
	const navigations = await holdPairing(page);
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	await connectByRemote(page);
	await expect.poll(() => across.probes).toEqual([LINKED]);
	// What a disabled button does to the mark, which is the reason for the case.
	await expect(page.locator('body')).toBeFocused();

	expect(await pressBack(page)).toBe(false);
	await expect(page.locator('#next')).toBeFocused();
	await page.keyboard.press('Enter');
	await expect.poll(() => across.probes).toEqual([LINKED, LINKED]);
	expect(navigations).toEqual([]);
});

test('BACK while checking leaves a mark the user already moved off CONNECT', async ({ page }) => {
	const { across, navigations } = await checkingWithNoServer(page);
	await page.keyboard.press('ArrowDown');
	await expect(page.locator('#last')).toBeFocused();
	expect(await pressBack(page)).toBe(false);
	await expectQuestionBack(page, across, navigations);
	await expect(page.locator('#last')).toBeFocused();
});

test('BACK on a question nobody pressed CONNECT on leaves the mark where it was', async ({
	page
}) => {
	const across = await stubAcross(page, []);
	await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
	await expect(page.locator('#whole-toggle')).toBeFocused();
	expect(await pressBack(page)).toBe(false);
	await expect(page.locator('#whole-toggle')).toBeFocused();
	await page.evaluate(() => (document.activeElement as HTMLElement).blur());
	expect(await pressBack(page)).toBe(false);
	await expect(page.locator('#next')).not.toBeFocused();
	expect(across.probes).toEqual([]);
});

// ---- a BACK on the address screen drops a typed attempt still out ----------

/** A typed address: the last number 45 under the stand-in's prefix and port. */
const TYPED = 'http://192.168.1.45:42143';
/** A server's new address typed on CHANGE THE ADDRESS: the last number 46. */
const MOVED = 'http://192.168.1.46:42143';

/** The last number by the remote's number keys, then NEXT by the mark, as a TV does it. */
async function typeAndNext(page: Page, digits: string) {
	await expect(page.locator('#next')).toBeFocused();
	for (const d of digits) await page.keyboard.press(d);
	await expect(page.locator('#last')).toHaveValue(digits);
	await page.keyboard.press('Enter');
}

/** #address as it was before NEXT: what was typed, NEXT live with the mark on it. */
async function expectAddressBack(page: Page, digits: string) {
	await expect(page.locator('#next')).toBeVisible();
	await expect(page.locator('#next')).toBeEnabled();
	await expect(page.locator('#next')).toHaveText('NEXT →');
	await expect(page.locator('#checking')).toHaveText('');
	await expect(page.locator('#last')).toHaveValue(digits);
	await expect(page.locator('#next')).toBeFocused();
}

/** Nothing stored, moved or opened, and the page where it was. */
function expectNothingChanged(page: Page, across: Across, navigations: string[]) {
	expect(across.remembered).toEqual([]);
	expect(across.moved).toEqual([]);
	expect(navigations).toEqual([]);
	expect(page.url().startsWith(page9)).toBe(true);
}

/** START, the last number, NEXT, and the probe held: a fresh TV pairing by hand. */
async function typedCheckingWithNoServer(page: Page) {
	const across = await stubAcross(page, []);
	const navigations = await holdPairing(page, TYPED);
	await open9(page, page9);
	await page.locator('#start').click();
	await typeAndNext(page, '45');
	await expect.poll(() => across.probes).toEqual([TYPED]);
	await expect(page.locator('#checking')).toHaveText('CHECKING 192.168.1.45:42143…');
	await expect(page.locator('#next')).toBeDisabled();
	// What a disabled button does to the mark, which is why it is put back.
	await expect(page.locator('body')).toBeFocused();
	await countAnswers(page);
	return { across, navigations };
}

for (const ok of [true, false])
	test(`BACK while a typed address is checking, no server: the address step comes back, a late ${ok ? 'answer' : 'failure'} changes nothing, and NEXT works again`, async ({
		page
	}) => {
		const { across, navigations } = await typedCheckingWithNoServer(page);

		// The app's to take: its first press only toasts, and this page stays.
		expect(await pressBack(page)).toBe(false);
		await expectAddressBack(page, '45');
		expectNothingChanged(page, across, navigations);

		across.release(ok);
		await expect.poll(() => answersLanded(page)).toBe(1);
		await settleAnswer(page);
		await expectAddressBack(page, '45');
		await expect(page.locator('#retry')).toBeHidden();
		expectNothingChanged(page, across, navigations);
		expect(across.opened).toEqual([]);
		expect(across.probes).toEqual([TYPED]);

		// NEXT again for the same address, inside the page's 2 s window for the
		// answer just dropped, on purpose: this press's own answer counts.
		await page.keyboard.press('Enter');
		await expect.poll(() => across.probes).toEqual([TYPED, TYPED]);
		await expect(page.locator('#next')).toBeDisabled();
		across.release(true);
		await expect.poll(() => across.remembered).toEqual([TYPED]);
		await expect.poll(() => navigations).toEqual([`${TYPED}/pair/tv`]);
		await settleAnswer(page);
		expect(across.remembered).toEqual([TYPED]);
	});

test('BACK again on the address step it put back answers false, and a late answer still changes nothing', async ({
	page
}) => {
	const { across, navigations } = await typedCheckingWithNoServer(page);
	expect(await pressBack(page)).toBe(false);
	expect(await pressBack(page)).toBe(false);
	await expectAddressBack(page, '45');
	across.release(true);
	await expect.poll(() => answersLanded(page)).toBe(1);
	await settleAnswer(page);
	await expectAddressBack(page, '45');
	expectNothingChanged(page, across, navigations);
});

test('BACK while a typed address is checking leaves a mark the user already moved off NEXT', async ({
	page
}) => {
	const { across, navigations } = await typedCheckingWithNoServer(page);
	await page.locator('#whole-toggle').focus();
	expect(await pressBack(page)).toBe(false);
	await expect(page.locator('#next')).toBeEnabled();
	await expect(page.locator('#checking')).toHaveText('');
	await expect(page.locator('#whole-toggle')).toBeFocused();
	expectNothingChanged(page, across, navigations);
});

for (const ok of [true, false])
	test(`ADD A SERVER: BACK while NEXT is checking returns to the library, and a late ${ok ? 'answer' : 'failure'} saves and moves nothing`, async ({
		page
	}) => {
		const across = await stubAcross(page, three);
		const navigations = await holdPairing(page, TYPED);
		await open9(page, `${page9}#add`);
		await typeAndNext(page, '45');
		await expect.poll(() => across.probes).toEqual([TYPED]);
		await expect(page.locator('#next')).toBeDisabled();
		await countAnswers(page);

		// The library in use opens, which is a loadUrl: this document runs on
		// until it commits, and the stand-in's open() records and stays, as the
		// document does meanwhile.
		expect(await pressBack(page)).toBe(true);
		await expect.poll(() => across.opened).toEqual([HOME]);

		across.release(ok);
		await expect.poll(() => answersLanded(page)).toBe(1);
		await settleAnswer(page);
		expectNothingChanged(page, across, navigations);
		await expect(page.locator('#retry')).toBeHidden();
		expect(across.opened).toEqual([HOME]);
		expect(across.probes).toEqual([TYPED]);
	});

for (const ok of [true, false])
	test(`CHANGE THE ADDRESS: BACK while NEXT is checking is the app's, and a late ${ok ? 'answer' : 'failure'} moves and saves nothing`, async ({
		page
	}) => {
		const across = await stubAcross(page, three);
		// The other servers the not-answering screen offers answer at once; HOME's
		// own retry, should one tick, is held and never released.
		across.answers.set(ZEN, false);
		across.answers.set(STUDIO, false);
		const navigations = await holdPairing(page, MOVED);
		await open9(page, `${page9}#lost=${encodeURIComponent(HOME)}`);
		await expect(page.locator('#lost-title')).toContainText('192.168.1.23:42143');
		await page.locator('#change').click();
		await expect(page.locator('#address-label')).toHaveText(
			"01 — LIVING ROOM'S NEW ADDRESS · ON ITS SCREEN, UNDER THE CODE"
		);
		await countAnswers(page);
		await typeAndNext(page, '46');
		await expect.poll(() => across.probes).toContain(MOVED);
		await expect(page.locator('#next')).toBeDisabled();

		// No step of the page's own here: the app takes a history step, or toasts
		// with nothing to step back to, and this document runs on either way.
		expect(await pressBack(page)).toBe(false);
		await expectAddressBack(page, '46');

		across.release(ok, MOVED);
		await expect.poll(() => answersFor(page, MOVED)).toBe(1);
		await settleAnswer(page);
		await expectAddressBack(page, '46');
		await expect(page.locator('#retry')).toBeHidden();
		expectNothingChanged(page, across, navigations);
		expect(across.opened).toEqual([]);
		expect(across.probes.filter((at) => at === MOVED)).toEqual([MOVED]);
	});

/** How many times the page has asked the bridge to probe [at]. */
const probesOf = (across: Across, at: string) => across.probes.filter((p) => p === at).length;

test('CHANGE THE ADDRESS again after a retry that failed: NEXT for the same address inside 2 s of that failure is checked, and moves the entry', async ({
	page
}) => {
	// A press is a new attempt: the not-answering screen's own retry, failing,
	// fills the page's 2 s window for a repeated answer, and NEXT for the same
	// address inside it must still count. Paused, so "inside 2 s" holds on a
	// loaded box, where a real-time second NEXT would land after the window and
	// pass whatever the page did. Installed and paused as the 5 s retry case
	// above is, and for the same reasons; never 5 s on the not-answering
	// screen, or its tick probes the new address again and `release` answers
	// that probe instead.
	await page.clock.install({ time: new Date('2026-11-04T10:00:00Z') });
	await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 30_000));
	const across = await stubAcross(page, three);
	across.answers.set(ZEN, false);
	across.answers.set(STUDIO, false);
	const navigations = await holdPairing(page, MOVED);
	await page.goto(`${page9}#lost=${encodeURIComponent(HOME)}`);
	await page.clock.runFor(1000);
	await expect(page.locator('html[data-routed]')).toHaveCount(1);
	await countAnswers(page);
	await page.locator('#change').click();
	await expect(page.locator('#address-label')).toHaveText(
		"01 — LIVING ROOM'S NEW ADDRESS · ON ITS SCREEN, UNDER THE CODE"
	);

	// The new address does not answer: the not-answering screen, for it.
	await typeAndNext(page, '46');
	await expect.poll(() => probesOf(across, MOVED)).toBe(1);
	across.release(false, MOVED);
	await expect(page.locator('#lost-title')).toContainText('192.168.1.46:42143');
	// The first failure's window closes before the retry's answer lands: a
	// retry inside it is swallowed by the window itself and fills nothing.
	await page.clock.runFor(2100);

	// TRY AGAIN, and its failure lands: a repaint, and the window is filled.
	await page.locator('#retry').click();
	await expect.poll(() => probesOf(across, MOVED)).toBe(2);
	across.release(false, MOVED);
	await expect.poll(() => answersFor(page, MOVED)).toBe(2);
	await expect(page.locator('#lost-meta')).toContainText('TRIED 2 TIMES');

	// CHANGE THE ADDRESS is still that entry's, and the same address again.
	await page.locator('#change').click();
	await expect(page.locator('#address-label')).toHaveText(
		"01 — LIVING ROOM'S NEW ADDRESS · ON ITS SCREEN, UNDER THE CODE"
	);
	await typeAndNext(page, '46');
	await expect.poll(() => probesOf(across, MOVED)).toBe(3);
	await expect(page.locator('#next')).toBeDisabled();
	across.release(true, MOVED);
	await expect.poll(() => answersFor(page, MOVED)).toBe(3);
	// `move` is a call, answered on the stand-in's timer, and the navigation
	// waits for it.
	await page.clock.runFor(200);
	await expect.poll(() => across.moved).toEqual([[HOME, MOVED]]);
	await expect.poll(() => navigations).toEqual([`${MOVED}/pair/tv`]);
	expect(across.remembered).toEqual([]);
	expect(across.opened).toEqual([]);
});

/** THIS PHONE's own library, which makes START's BACK the first screen again. */
const LOCAL_ENTRY: StubServer = {
	origin: 'https://local.tsundoku.invalid',
	name: '',
	tvName: '',
	opened: 1,
	local: true
};

test("from THIS PHONE's PAIR →, BACK while NEXT is checking drops it, so the next START does not take its late answer", async ({
	page
}) => {
	const across = await stubAcross(page, [LOCAL_ENTRY]);
	const navigations = await holdPairing(page, TYPED);
	await open9(page, page9);
	await expect(page.locator('#welcome-back')).toBeVisible();
	await page.locator('#start').click();
	await typeAndNext(page, '45');
	await expect.poll(() => across.probes).toEqual([TYPED]);
	await countAnswers(page);

	expect(await pressBack(page)).toBe(true);
	await expect(page.locator('#welcome-back')).toBeVisible();
	await expect(page.locator('#next')).toBeHidden();

	// START again: the address step, empty, and the old attempt's answer
	// lands on it.
	await page.locator('#start').click();
	await expect(page.locator('#next')).toBeVisible();
	await expect(page.locator('#last')).toHaveValue('');
	across.release(true);
	await expect.poll(() => answersLanded(page)).toBe(1);
	await settleAnswer(page);
	expectNothingChanged(page, across, navigations);
	await expect(page.locator('#next')).toBeEnabled();
	await expect(page.locator('#checking')).toHaveText('');
	expect(across.opened).toEqual([]);

	// The same address again inside the 2 s window of the answer just dropped.
	await typeAndNext(page, '45');
	await expect.poll(() => across.probes).toEqual([TYPED, TYPED]);
	across.release(true);
	await expect.poll(() => across.remembered).toEqual([TYPED]);
	await expect.poll(() => navigations).toEqual([`${TYPED}/pair/tv`]);
});

// ---- the band's opening waits a moment, and BACK or a new press ends it ----

/**
 * A clock that moves only by `runFor`, installed before the stand-in and paused
 * a margin ahead of the page's own clock, as the 5 s retry case's is and for
 * the same reasons. The band's opening is 1.2 s after its press: in real time
 * a BACK on a loaded box can land after it, and a case that is red under load
 * with the page right proves nothing.
 */
async function pauseClock(page: Page) {
	await page.clock.install({ time: new Date('2026-11-04T10:00:00Z') });
	await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 30_000));
}

/** `open9` on a paused clock: the stand-in answers every read on a timer. */
async function open9Paused(page: Page, url: string) {
	await page.goto(url);
	await page.clock.runFor(1000);
	await expect(page.locator('html[data-routed]')).toHaveCount(1);
}

const openedBy = (page: Page) => page.evaluate(() => window.__servers!.opened);

/** STUDIO's band up, its opening still waiting. */
async function expectOpening(page: Page) {
	await expect(page.locator('#already')).toHaveText('ALREADY IN SERVERS AS STUDIO · OPENING');
	await expect(page.locator('#address')).toHaveClass(/with-band/);
	expect(await openedBy(page)).toEqual([]);
}

/** The band gone with the opening it promised, and the column under no band. */
async function expectNoOpening(page: Page) {
	await expect(page.locator('#already')).toBeHidden();
	await expect(page.locator('#address')).not.toHaveClass(/with-band/);
}

test('ADD A SERVER: an address already in the list opens a moment after its band, not at once', async ({
	page
}) => {
	// What every case below ends: without them, the opening comes on this
	// clock too.
	await pauseClock(page);
	await stubServers(page, three);
	await open9Paused(page, `${page9}#add`);
	await typeAndNext(page, '61');
	await expectOpening(page);
	await page.clock.runFor(1000);
	expect(await openedBy(page)).toEqual([]);
	await page.clock.runFor(500);
	expect(await openedBy(page)).toEqual([STUDIO]);
});

test('ADD A SERVER: BACK before an address already in the list opens returns to the library, and the other never opens', async ({
	page
}) => {
	await pauseClock(page);
	await stubServers(page, three);
	await open9Paused(page, `${page9}#add`);
	await typeAndNext(page, '61');
	await expectOpening(page);

	// The library in use opens, a loadUrl this document outlives, and the
	// opening the band promised is not sent after it.
	expect(await pressBack(page)).toBe(true);
	expect(await openedBy(page)).toEqual([HOME]);
	await page.clock.runFor(1500);
	expect(await openedBy(page)).toEqual([HOME]);
	expect(await page.evaluate(() => window.__servers!.probes)).toEqual([]);
	expect(await page.evaluate(() => window.__servers!.remembered)).toEqual([]);
});

test("CHANGE THE ADDRESS: BACK before an address already in the list opens is the app's, the address step comes back without the band, and nothing opens", async ({
	page
}) => {
	await pauseClock(page);
	await stubServers(page, three);
	await open9Paused(page, `${page9}#lost=${encodeURIComponent(HOME)}`);
	await page.locator('#change').click();
	await expect(page.locator('#address-label')).toHaveText(
		"01 — LIVING ROOM'S NEW ADDRESS · ON ITS SCREEN, UNDER THE CODE"
	);
	await typeAndNext(page, '61');
	await expectOpening(page);

	// No step of the page's own: the app takes a history step, or toasts, and
	// this document runs on, so the screen is put back as it was before NEXT.
	expect(await pressBack(page)).toBe(false);
	await expectAddressBack(page, '61');
	await expectNoOpening(page);
	await page.clock.runFor(1500);
	expect(await openedBy(page)).toEqual([]);
	await expectAddressBack(page, '61');
	await expectNoOpening(page);

	// NEXT again is a new press, and its opening comes.
	await page.keyboard.press('Enter');
	await expectOpening(page);
	await page.clock.runFor(1500);
	expect(await openedBy(page)).toEqual([STUDIO]);
});

test('ADD A SERVER: NEXT pressed again on an address already in the list opens it once, a moment after the last press', async ({
	page
}) => {
	await pauseClock(page);
	await stubServers(page, three);
	await open9Paused(page, `${page9}#add`);
	await typeAndNext(page, '61');
	await expectOpening(page);
	await page.clock.runFor(600);
	await page.keyboard.press('Enter');
	await expectOpening(page);
	// 1.3 s after the first press, 0.7 s after the second.
	await page.clock.runFor(700);
	expect(await openedBy(page)).toEqual([]);
	await page.clock.runFor(600);
	expect(await openedBy(page)).toEqual([STUDIO]);
	await page.clock.runFor(1500);
	expect(await openedBy(page)).toEqual([STUDIO]);
});

test('ADD A SERVER: NEXT for a new address while an address already in the list waits to open checks the new one, and the other never opens', async ({
	page
}) => {
	await pauseClock(page);
	await stubServers(page, three, { [TYPED]: { ok: true, hold: true } });
	await open9Paused(page, `${page9}#add`);
	await typeAndNext(page, '61');
	await expectOpening(page);
	await page.locator('#last').fill('45');
	await page.locator('#next').focus();
	await page.keyboard.press('Enter');
	await expect(page.locator('#checking')).toHaveText('CHECKING 192.168.1.45:42143…');
	await expectNoOpening(page);
	await page.clock.runFor(1500);
	expect(await openedBy(page)).toEqual([]);
	expect(await page.evaluate(() => window.__servers!.probes)).toEqual([TYPED]);
	await expect(page.locator('#checking')).toHaveText('CHECKING 192.168.1.45:42143…');
});

test('ADD A SERVER: TYPE THE WHOLE ADDRESS while an address already in the list waits to open empties the field, and the other never opens', async ({
	page
}) => {
	await pauseClock(page);
	await stubServers(page, three);
	await open9Paused(page, `${page9}#add`);
	await typeAndNext(page, '61');
	await expectOpening(page);
	await page.keyboard.press('ArrowDown');
	await expect(page.locator('#whole-toggle')).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.locator('#last')).toHaveValue('');
	await expectNoOpening(page);
	await page.clock.runFor(1500);
	expect(await openedBy(page)).toEqual([]);
});

test('a link arriving while an address already in the list waits to open asks its question, and the other never opens', async ({
	page
}) => {
	await pauseClock(page);
	await stubServers(page, three);
	await open9Paused(page, `${page9}#add`);
	await typeAndNext(page, '61');
	await expectOpening(page);

	// A second launch reaches the open document as a hash change.
	await page.evaluate((at) => {
		location.hash = `#ask=${encodeURIComponent(at)}`;
	}, LINKED);
	await expect(page.locator('html[data-routed]')).toHaveCount(0);
	await page.clock.runFor(100);
	await expect(page.locator('html[data-routed]')).toHaveCount(1);
	const question = 'THIS ADDRESS CAME FROM A LINK · NOTHING IS SAVED UNTIL YOU PRESS CONNECT';
	await expect(page.locator('#already')).toHaveText(question);
	await expect(page.locator('#next')).toHaveText('CONNECT →');
	await page.clock.runFor(1500);
	expect(await openedBy(page)).toEqual([]);
	await expect(page.locator('#already')).toHaveText(question);
	await expect(page.locator('#address')).toHaveClass(/with-band/);
	await expect(page.locator('#next')).toHaveText('CONNECT →');
});

for (const ok of [true, false])
	test(`ADD A SERVER: an address already in the list pressed while another is checking drops that one, whose late ${ok ? 'answer' : 'failure'} pairs nothing`, async ({
		page
	}) => {
		await pauseClock(page);
		await stubServers(page, three, { [TYPED]: { ok, hold: true } });
		const navigations = await holdPairing(page, TYPED);
		await open9Paused(page, `${page9}#add`);
		await typeAndNext(page, '45');
		await expect(page.locator('#next')).toBeDisabled();
		// Enter in the field submits its form, which a disabled NEXT does not
		// stop: a phone's keyboard, or a TV's pad on the field.
		await page.locator('#last').fill('61');
		await page.locator('#last').press('Enter');
		await expectOpening(page);
		await expect(page.locator('#checking')).toHaveText('');
		await expect(page.locator('#next')).toBeEnabled();

		await answerHeld(page, TYPED, ok);
		await expect(page.locator('#already')).toHaveText('ALREADY IN SERVERS AS STUDIO · OPENING');
		await expect(page.locator('#retry')).toBeHidden();
		await page.clock.runFor(1500);
		expect(await page.evaluate(() => window.__servers!.remembered)).toEqual([]);
		expect(navigations).toEqual([]);
		expect(await openedBy(page)).toEqual([STUDIO]);
	});

// ---- #lost= is a fragment too ----------------------------------------------

test('a #lost= for an origin not in the list asks: no probe and no remember until CONNECT, then one of each', async ({
	page
}) => {
	const across = await stubAcross(page, three);
	const navigations = await holdPairing(page);
	// MainActivity.onReceivedError writes this for any failed main-frame load,
	// a page's own closed port or an external link included, unasked.
	await open9(page, `${page9}?t=${TOKEN}#lost=${encodeURIComponent(LINKED)}`);
	await expect(page.locator('#already')).toBeVisible();
	await expect(page.locator('#last')).toHaveValue(LINKED);
	await expect(page.locator('#next')).toHaveText('CONNECT →');
	await expect(page.locator('#retry')).toBeHidden();
	expect(page.url()).toBe(`${page9}?t=${TOKEN}`);

	// One retry tick of the not-answering screen is 5 s, and that tick is what
	// would store it.
	await page.waitForTimeout(5600);
	expect(across.probes).toEqual([]);
	expect(across.remembered).toEqual([]);

	across.answers.set(LINKED, true);
	await page.locator('#next').click();
	await expect.poll(() => across.remembered).toEqual([LINKED]);
	expect(across.probes).toEqual([LINKED]);
	await expect.poll(() => navigations).toEqual([`${LINKED}/pair/tv`]);
});

test('a #lost= for a server in the list still reaches the not-answering screen, retries, and opens it', async ({
	page
}) => {
	const across = await stubAcross(page, three);
	across.answers.set(HOME, false);
	await open9(page, `${page9}#lost=${encodeURIComponent(HOME)}`);
	await expect(page.locator('#retry')).toBeVisible();
	await expect(page.locator('#lost-title')).toContainText('LIVING ROOM');
	await expect(page.locator('#already')).toBeHidden();
	const tried = () => across.probes.filter((at) => at === HOME).length;
	await expect.poll(tried, { timeout: 8000 }).toBe(1);
	across.answers.set(HOME, true);
	await expect.poll(tried, { timeout: 8000 }).toBe(2);
	await expect.poll(() => across.opened).toEqual([HOME]);
	expect(across.remembered).toEqual([]);
});

test('a #lost= spelled in capitals is still the server in the list', async ({ page }) => {
	const across = await stubAcross(page, three);
	await open9(page, `${page9}#lost=${encodeURIComponent('HTTP://192.168.1.23:42143')}`);
	await expect(page.locator('#retry')).toBeVisible();
	await expect(page.locator('#already')).toBeHidden();
	expect(across.remembered).toEqual([]);
});

test('a #lost= that is not http(s) is refused, and nothing is asked', async ({ page }) => {
	const across = await stubAcross(page, three);
	await open9(page, `${page9}#lost=${encodeURIComponent('ftp://zen.local')}`);
	await expect(page.locator('#refused')).toBeVisible();
	await expect(page.locator('#already')).toBeHidden();
	await expect(page.locator('#last')).toHaveValue('');
	expect(across.probes).toEqual([]);
});

test('a server remembered just before its /pair/tv failed is in the list: the not-answering screen, stored once', async ({
	page
}) => {
	const across = await stubAcross(page, three);
	const navigations = await holdPairing(page);
	await open9(page, `${page9}?t=${TOKEN}#ask=${encodeURIComponent(LINKED)}`);
	across.answers.set(LINKED, true);
	await page.locator('#next').click();
	await expect.poll(() => navigations).toEqual([`${LINKED}/pair/tv`]);
	expect(across.remembered).toEqual([LINKED]);
	// The aborted load commits an error page; a goto before that is interrupted
	// by it (red 4 of 5 under --repeat-each).
	await expect.poll(() => page.url()).toContain('chrome-error');

	// That load failed, and onReceivedError loads the app's page again: the
	// bridge's remember is synchronous, so the list already holds the address.
	await open9(page, `${page9}?t=${TOKEN}#lost=${encodeURIComponent(LINKED)}`);
	await expect(page.locator('#retry')).toBeVisible();
	await expect(page.locator('#lost-title')).toContainText('library.example.com:8443');
	await expect(page.locator('#already')).toBeHidden();
	expect(across.remembered).toEqual([LINKED]);
});

test('a #lost= that asks stops the retry of the not-answering screen it replaces', async ({
	page
}) => {
	const across = await stubAcross(page, three);
	across.answers.set(HOME, false);
	await open9(page, `${page9}#lost=${encodeURIComponent(HOME)}`);
	await expect(page.locator('#retry')).toBeVisible();
	await page.evaluate((at) => {
		location.hash = '#lost=' + encodeURIComponent(at);
	}, LINKED);
	await expect(page.locator('#already')).toBeVisible();
	const before = across.probes.length;
	await page.waitForTimeout(5600);
	expect(across.probes.slice(before)).toEqual([]);
	await expect(page.locator('#retry')).toBeHidden();
});

// ---- the 80-character limit holds in the page ------------------------------

/** An origin of exactly `length` characters. */
const originOfLength = (length: number) => {
	const head = 'https://';
	const tail = '.example.net';
	const at = head + 'a'.repeat(length - head.length - tail.length) + tail;
	expect(at.length).toBe(length);
	return at;
};
const LONGEST = originOfLength(80);
const TOO_LONG = originOfLength(81);

test('a #lost= over 80 characters for an origin not in the list is refused, a retry tick later too', async ({
	page
}) => {
	const across = await stubAcross(page, three);
	await open9(page, `${page9}?t=${TOKEN}#lost=${encodeURIComponent(TOO_LONG)}`);
	const refusedAndNothingAsked = async () => {
		await expect(page.locator('#refused')).toBeVisible();
		await expect(page.locator('#already')).toBeHidden();
		await expect(page.locator('#last')).toHaveValue('');
		await expect(page.locator('#next')).toHaveText('NEXT →');
		await expect(page.locator('#retry')).toBeHidden();
		expect(across.probes).toEqual([]);
		expect(across.remembered).toEqual([]);
	};
	await refusedAndNothingAsked();
	expect(page.url()).toBe(`${page9}?t=${TOKEN}`);

	// One retry tick of the not-answering screen is 5 s, which is what would
	// have probed it.
	await page.waitForTimeout(5600);
	await refusedAndNothingAsked();
});

test('a #lost= of exactly 80 characters for an origin not in the list asks', async ({ page }) => {
	const across = await stubAcross(page, three);
	await open9(page, `${page9}#lost=${encodeURIComponent(LONGEST)}`);
	await expect(page.locator('#already')).toBeVisible();
	await expect(page.locator('#last')).toHaveValue(LONGEST);
	await expect(page.locator('#next')).toHaveText('CONNECT →');
	await expect(page.locator('#refused')).toBeHidden();
	expect(across.probes).toEqual([]);
	expect(across.remembered).toEqual([]);
});

test('a #lost= over 80 characters for a server in the list still reaches the not-answering screen and retries', async ({
	page
}) => {
	const across = await stubAcross(page, [
		{ origin: TOO_LONG, name: 'LONG ONE', tvName: '', opened: 1 }
	]);
	across.answers.set(TOO_LONG, false);
	await open9(page, `${page9}#lost=${encodeURIComponent(TOO_LONG)}`);
	await expect(page.locator('#retry')).toBeVisible();
	await expect(page.locator('#refused')).toBeHidden();
	await expect(page.locator('#already')).toBeHidden();
	const tried = () => across.probes.filter((at) => at === TOO_LONG).length;
	await expect.poll(tried, { timeout: 8000 }).toBe(1);
	across.answers.set(TOO_LONG, true);
	await expect.poll(tried, { timeout: 8000 }).toBe(2);
	await expect.poll(() => across.opened).toEqual([TOO_LONG]);
	expect(across.remembered).toEqual([]);
});

test('a #connect= over 80 characters for an origin not in the list is refused', async ({
	page
}) => {
	const across = await stubAcross(page, three);
	await open9(page, `${page9}?t=${TOKEN}#connect=${encodeURIComponent(TOO_LONG)}`);
	await expect(page.locator('#refused')).toBeVisible();
	await expect(page.locator('#already')).toBeHidden();
	await expect(page.locator('#last')).toHaveValue('');
	await expect(page.locator('#connect')).toBeHidden();
	expect(page.url()).toBe(`${page9}?t=${TOKEN}`);
	expect(across.probes).toEqual([]);
	expect(across.remembered).toEqual([]);
});

const BROKE_A_RULE = 'http(s)://HOST · NO LOGIN · PORT 1–65535';
const SAYS_TOO_LONG = 'OVER 80 CHARACTERS IS TOO LONG TO READ';
const setHash = (page: Page, door: string, at: string) =>
	page.evaluate(
		({ door, at }) => {
			location.hash = `#${door}=` + encodeURIComponent(at);
		},
		{ door, at }
	);

// Every fragment that asks the question, and #long=, the activity's own for
// Given.door's refusal: each says the real reason, stores nothing, and BACK
// stays the app's.
for (const door of ['ask', 'connect', 'lost', 'long'])
	test(`a #${door}= over 80 characters says why it was refused, and asks nothing`, async ({
		page
	}) => {
		const across = await stubAcross(page, three);
		await open9(page, `${page9}?t=${TOKEN}#${door}=${encodeURIComponent(TOO_LONG)}`);
		await expect(page.locator('#refused')).toBeVisible();
		await expect(page.locator('#refused-why')).toHaveText(SAYS_TOO_LONG);
		await expect(page.locator('#last')).toHaveValue('');
		await expect(page.locator('#already')).toBeHidden();
		await expect(page.locator('#next')).toBeFocused();
		expect(page.url()).toBe(`${page9}?t=${TOKEN}`);
		expect(await pressBack(page)).toBe(false);
		expect(across.opened).toEqual([]);
		expect(across.probes).toEqual([]);
		expect(across.remembered).toEqual([]);
	});

for (const door of ['bad', 'ask', 'connect', 'lost'])
	test(`a #${door}= refused for its form still names the rules, not the length`, async ({
		page
	}) => {
		await stubAcross(page, three);
		await open9(page, `${page9}#${door}=${encodeURIComponent('ftp://zen.local')}`);
		await expect(page.locator('#refused-why')).toHaveText(BROKE_A_RULE);
	});

test('each refusal draws its own reason, whichever came before it', async ({ page }) => {
	await stubAcross(page, three);
	await open9(page, `${page9}#long=${encodeURIComponent(TOO_LONG)}`);
	await expect(page.locator('#refused-why')).toHaveText(SAYS_TOO_LONG);
	await setHash(page, 'bad', 'ftp://zen.local');
	await expect(page.locator('#refused-why')).toHaveText(BROKE_A_RULE);
	await setHash(page, 'lost', TOO_LONG);
	await expect(page.locator('#refused-why')).toHaveText(SAYS_TOO_LONG);
	await setHash(page, 'ask', 'ftp://zen.local');
	await expect(page.locator('#refused-why')).toHaveText(BROKE_A_RULE);
});

test('the reason fits beside NOTHING WAS SAVED at a TV’s width, uncut', async ({ page }) => {
	await stubAcross(page, three);
	await open9(page, `${page9}#lost=${encodeURIComponent(TOO_LONG)}`);
	const band = page.locator('#refused');
	await expect(band).toBeVisible();
	for (const half of await band.locator(':scope > div').all())
		expect(await half.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
	const room = await band.evaluate((el) => {
		const css = getComputedStyle(el);
		return {
			inner: el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight),
			gap: parseFloat(css.columnGap)
		};
	});
	const first = await tvMonoWidth(page, '#refused > div:first-child');
	const why = await tvMonoWidth(page, '#refused-why');
	expect(first + room.gap + why).toBeLessThanOrEqual(room.inner);
});

// The same address twice: the fragment is settled, so the second is a hashchange
// and is refused again, once the user's own attempt has taken the first band away.
for (const door of ['ask', 'connect', 'lost', 'long'])
	test(`a #${door}= over 80 characters handed in twice is refused twice`, async ({ page }) => {
		const across = await stubAcross(page, three);
		await open9(page, `${page9}#${door}=${encodeURIComponent(TOO_LONG)}`);
		await expect(page.locator('#refused')).toBeVisible();
		await page.locator('#whole-toggle').click();
		await page.locator('#last').fill(LINKED);
		await page.locator('#next').click();
		await expect(page.locator('#refused')).toBeHidden();
		await expect.poll(() => across.probes).toEqual([LINKED]);

		await setHash(page, door, TOO_LONG);
		await expect(page.locator('#refused')).toBeVisible();
		await expect(page.locator('#refused-why')).toHaveText(SAYS_TOO_LONG);
		await expect(page.locator('#next')).toBeEnabled();
		expect(across.probes).toEqual([LINKED]);
		expect(across.remembered).toEqual([]);
	});

for (const door of ['lost', 'long'])
	test(`a #${door}= over 80 characters stops the retry of the not-answering screen it replaces`, async ({
		page
	}) => {
		const across = await stubAcross(page, three);
		across.answers.set(HOME, false);
		await open9(page, `${page9}#lost=${encodeURIComponent(HOME)}`);
		await expect(page.locator('#retry')).toBeVisible();
		await setHash(page, door, TOO_LONG);
		await expect(page.locator('#refused')).toBeVisible();
		const before = across.probes.length;
		await page.waitForTimeout(5600);
		expect(across.probes.slice(before)).toEqual([]);
		await expect(page.locator('#retry')).toBeHidden();
		await expect(page.locator('#refused')).toBeVisible();
	});

// A refusal does not take back a CONNECT the user already pressed: only a late
// failure is dropped, and a success still pairs (doc/ANDROID.md).
for (const ok of [true, false])
	test(`a link over 80 characters while CONNECT is checking: a late ${ok ? 'answer pairs what was pressed' : 'failure leaves the refusal'}`, async ({
		page
	}) => {
		const across = await stubAcross(page, three);
		const navigations = await holdPairing(page);
		await open9(page, `${page9}#ask=${encodeURIComponent(LINKED)}`);
		await page.locator('#next').click();
		await expect.poll(() => across.probes).toEqual([LINKED]);

		await setHash(page, 'lost', TOO_LONG);
		await expect(page.locator('#refused')).toBeVisible();
		await page.evaluate(({ at, ok }) => window.__tvProbe?.(at, ok), { at: LINKED, ok });

		if (ok) {
			await expect.poll(() => across.remembered).toEqual([LINKED]);
			await expect.poll(() => navigations).toEqual([`${LINKED}/pair/tv`]);
			return;
		}
		await page.evaluate(() => new Promise((done) => setTimeout(done, 300)));
		await expect(page.locator('#refused')).toBeVisible();
		await expect(page.locator('#retry')).toBeHidden();
		expect(across.remembered).toEqual([]);
		expect(across.probes).toEqual([LINKED]);
	});

test('NEXT on the refusal, pressed twice, has nothing to ask about', async ({ page }) => {
	const across = await stubAcross(page, three);
	await open9(page, `${page9}#lost=${encodeURIComponent(TOO_LONG)}`);
	await expect(page.locator('#next')).toBeFocused();
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await expect(page.locator('#last')).toHaveValue('');
	expect(across.probes).toEqual([]);
	expect(across.remembered).toEqual([]);
});

test('a #connect= over 80 characters for a server in the list opens it, with no question', async ({
	page
}) => {
	const across = await stubAcross(page, [
		{ origin: TOO_LONG, name: 'LONG ONE', tvName: '', opened: 1 }
	]);
	across.answers.set(TOO_LONG, true);
	await open9(page, `${page9}#connect=${encodeURIComponent(TOO_LONG)}`);
	await expect.poll(() => across.opened).toEqual([TOO_LONG]);
	expect(across.probes).toEqual([TOO_LONG]);
	expect(across.remembered).toEqual([]);
	await expect(page.locator('#refused')).toBeHidden();
	await expect(page.locator('#already')).toBeHidden();
});

test('a typed whole address stops at the field’s 80 and does not ask the question', async ({
	page
}) => {
	const across = await stubAcross(page, three);
	await open9(page, `${page9}#add`);
	await page.locator('#whole-toggle').click();
	await page.locator('#last').pressSequentially(TOO_LONG);
	await expect(page.locator('#last')).toHaveValue(TOO_LONG.slice(0, 80));
	await page.locator('#next').click();
	await expect.poll(() => across.probes).toEqual([TOO_LONG.slice(0, 80)]);
	await expect(page.locator('#refused')).toBeHidden();
	await expect(page.locator('#already')).toBeHidden();
});

test('the question fits a TV: the band whole, an 80-character address over the buttons', async ({
	page
}) => {
	await stubBridge(page, { answer: true });
	// The longest an address gets here (Given.MAX_ASKED, the address screen's
	// own maxLength).
	const longest = 'https://' + 'a'.repeat(40) + '.' + 'b'.repeat(19) + '.example.net';
	expect(longest.length).toBe(80);
	await open9(page, `${page9}#ask=${encodeURIComponent(longest)}`);
	await expect(page.locator('#already')).toBeVisible();

	// The band does not wrap, so it must fit at a TV's 0.6 em a glyph.
	const room = await page
		.locator('#already')
		.evaluate((el) => el.clientWidth - parseFloat(getComputedStyle(el).paddingLeft) * 2);
	expect(await tvMonoWidth(page, '#already-line')).toBeLessThanOrEqual(room);

	// The meta line carries the address whole and ends above the buttons, at
	// a TV's width: 0.6 em a glyph, not this box's narrower font.
	await expect(page.locator('#tv-meta')).toContainText(longest);
	const sits = await overTheButtons(page, '#tv-meta');
	expect(sits.overNext).toBeGreaterThan(0);
	expect(sits.overToggle).toBeGreaterThan(0);

	// And the column sits under the band, as with every band on the address
	// screen.
	const band = await page.locator('#already').evaluate((el) => el.getBoundingClientRect().bottom);
	const label = await page
		.locator('.address-label')
		.evaluate((el) => el.getBoundingClientRect().top);
	expect(label).toBeGreaterThanOrEqual(band);
});

// ---- the hint under the longest address -------------------------------------

/** The address screen's ordinary hint, the whole-address one: what "the usual gap" is measured on. */
async function usualGap(page: Page): Promise<number> {
	await open9(page, page9);
	await page.keyboard.press('Enter'); // START →
	await page.locator('#whole-toggle').click();
	await expect(page.locator('#tv-meta')).toContainText('OVER TAILSCALE');
	const usual = await overTheButtons(page, '#tv-meta');
	expect(usual.lines).toBe(2);
	expect(usual.overNext).toBe(usual.overToggle);
	return usual.overNext;
}

/**
 * The addresses the limit allows, by how the line can break in them: the wrap
 * is what breaks, so each shape is here, and the 79 beside the 80.
 */
const NO_BREAK = 'https://' + 'a'.repeat(60) + '.example.net';
const HYPHENS = 'https://' + 'ab-'.repeat(19) + 'cde.example.net';
const LAST_PORT = 'https://' + 'a'.repeat(66) + ':42143';
for (const [what, at, length] of [
	['of 79 characters', originOfLength(79), 79],
	['of exactly 80', originOfLength(80), 80],
	['of 80 with nowhere to break but the end', NO_BREAK, 80],
	['of 80 with a break every three characters', HYPHENS, 80],
	['of 80 ending in a port', LAST_PORT, 80],
	['of 24', 'https://name.ts.net:8443', 24]
] as const) {
	test(`the question's hint ends above the buttons by the usual gap, for an address ${what}`, async ({
		page
	}) => {
		expect(at.length).toBe(length);
		const gap = await usualGap(page);
		expect(gap).toBeGreaterThan(0);

		await stubBridge(page, { answer: true });
		await open9(page, `${page9}#ask=${encodeURIComponent(at)}`);
		await expect(page.locator('#already')).toBeVisible();
		await expect(page.locator('#next')).toHaveText('CONNECT →');
		await expect(page.locator('#whole-toggle')).toHaveText('USE THE LAST NUMBER');
		await expect(page.locator('#tv-meta')).toContainText(at);
		await expect(page.locator('#tv-meta')).toContainText('BACK LEAVES WITHOUT SAVING IT');

		const sits = await overTheButtons(page, '#tv-meta');
		expect(sits.overNext).toBeGreaterThanOrEqual(gap);
		expect(sits.overToggle).toBeGreaterThanOrEqual(gap);
		expect(sits.lines).toBe(2);

		// The address stands whole on its own line: the line that says whose
		// server this is must not wrap, whatever the break opportunities in it.
		expect(
			await page.locator('#tv-meta').evaluate((el) => {
				const range = document.createRange();
				range.selectNode(el.firstChild!);
				return new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top))).size;
			})
		).toBe(1);
	});
}

test.describe('on a phone, 360 x 780', () => {
	// The phone app's user agent is what makes this page a phone (Form.kt).
	test.use({
		viewport: { width: 360, height: 780 },
		userAgent:
			'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36 TsundokuApp/2026.11.30'
	});

	test('the length refusal is read whole on the phone column', async ({ page }) => {
		await stubAcross(page, three);
		await page.addInitScript(() => {
			Object.assign(window.TsundokuTV!, { network: () => 'home' });
		});
		await open9(page, `${page9}#lost=${encodeURIComponent(TOO_LONG)}`);
		await expect(page.locator('html')).toHaveAttribute('data-device', 'phone');
		await expect(page.locator('#refused-why')).toHaveText(SAYS_TOO_LONG);
		for (const half of await page.locator('#refused > div').all())
			expect(await half.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
	});

	test('the question stands on the phone column, whole, with no keyboard up', async ({ page }) => {
		await page.addInitScript(() => {
			const w = window as unknown as { __keyboard: number };
			w.__keyboard = 0;
			window.__bridge = { probes: [], remembered: [], pending: '' };
			window.TsundokuTV = {
				network: () => 'home',
				tvAddress: () => '192.168.1.40',
				prefix: () => '192.168.1.',
				defaultPort: () => 42143,
				remembered: () => '',
				servers: () => '[]',
				remember: (at: string) => window.__bridge!.remembered.push(at),
				probe: (at: string) => window.__bridge!.probes.push(at),
				keyboard: () => {
					w.__keyboard += 1;
				}
			};
		});
		await withAppBridge(page);
		const longest = 'https://' + 'a'.repeat(40) + '.' + 'b'.repeat(19) + '.example.net';
		await open9(page, `${page9}#ask=${encodeURIComponent(longest)}`);
		await expect(page.locator('html')).toHaveAttribute('data-device', 'phone');
		await expect(page.locator('#already')).toBeVisible();

		// A phone's band wraps, so the question is read whole, and the address
		// breaks rather than running off a 360 column.
		await expect(page.locator('#already-line')).toContainText('PRESS CONNECT');
		await expect(page.locator('#tv-meta')).toContainText(longest);
		for (const selector of ['#already-line', '#tv-meta', '#next', '#whole-toggle']) {
			const r = await page.locator(selector).evaluate((el) => {
				const b = el.getBoundingClientRect();
				return { right: b.right, bottom: b.bottom, over: el.scrollWidth - el.clientWidth };
			});
			expect(r.right, selector).toBeLessThanOrEqual(360);
			expect(r.bottom, selector).toBeLessThanOrEqual(780);
			expect(r.over, selector).toBeLessThanOrEqual(0);
		}

		// The keyboard is for typing, and nothing here needs it: it would push
		// the question up and put CONNECT under the thumb.
		expect(
			await page.evaluate(() => (window as unknown as { __keyboard: number }).__keyboard)
		).toBe(0);
		expect(await asked(page)).toEqual({ probes: [], remembered: [] });

		await page.locator('#next').click();
		expect(await asked(page)).toEqual({ probes: [longest], remembered: [] });
	});
});
