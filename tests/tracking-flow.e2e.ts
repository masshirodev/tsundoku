import { expect, test } from './fixtures';
import { hydrated } from './helpers/hydration';

/**
 * Tracking end to end (doc/TRACKING.md), as the e2e server has it: no
 * sign-ins, no app keys, no catalogue reachable. Read-only: what the series
 * screen's LISTS line (TRACKING was its own row before) and SETTINGS
 * say when nothing is signed in. Signing in itself leaves
 * for the catalogue's own page, and is the db spec's to check.
 */
test('the LISTS line asks for a sign-in, and sends nothing', async ({ page }) => {
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: 'The Greatest Estate Developer' }).click();
	await page.waitForURL(/\/series\/\d+/);
	// LINK and TRACKING are one row now: AniList's line, MAL folded into it.
	const row = page.locator('[data-row="lists"]');
	const line = row.locator('[data-line="anilist"]');
	await expect(line.locator('.tag')).toHaveText('ANILIST');
	await expect(line.locator('.s .l')).toHaveText(['ANILIST AND MAL · NOT SIGNED IN']);
	await expect(line.locator('.s .r')).toHaveText(['NOTHING SENT']);
	await expect(line.getByRole('link', { name: 'SIGN IN →' })).toHaveAttribute('href', '/settings');
	// EDIT opens the sheet signed out too: ENTRY's CHANGE and UNLINK live there now,
	// and STATUS says nothing is signed in rather than offering what can't be sent.
	await line.getByRole('button', { name: 'EDIT' }).click();
	const sheet = page.getByRole('dialog', { name: 'Tracking' });
	await expect(sheet.locator('.sl', { hasText: 'STATUS' })).toContainText('NOTHING SIGNED IN');
	await expect(sheet.locator('.sts')).toHaveCount(0);
	await expect(sheet.locator('.pr .k')).toHaveText(['ANILIST', 'MAL']);
	await sheet.getByRole('button', { name: 'DONE' }).click();
	await expect(sheet).toBeHidden();
});

test('SETTINGS lists both catalogues, not signed in, and why they can’t be yet', async ({
	page
}) => {
	await page.goto('/settings');
	await expect(page.getByRole('heading', { name: '06 — CATALOGUES' })).toBeVisible();
	// Only CATALOGUES' rows: SETTINGS > 05's IMPORT A BACKUP is drawn as an account row too.
	const rows = page.getByRole('region', { name: '06 — CATALOGUES' }).locator('.acct');
	// TMDB's key row comes first (its own cases are in tmdb-key-flow.e2e.ts),
	// and Ranobe's row is there without a token too, saying so (doc/RANOBE.md).
	// KUMIKO, where WORDS sends, is last: a token and a deck (doc/JAPANESE.md).
	await expect(rows.locator('.label')).toHaveText(['TMDB', 'ANILIST', 'MAL', 'RANOBE', 'KUMIKO']);
	await expect(rows.locator('.name')).toHaveText([
		'No key',
		'Not signed in',
		'Not signed in',
		'No token',
		'No token'
	]);
	await expect(rows.nth(4).locator('.meta .not-tv')).toHaveText(
		'WORDS · A TOKEN AND A DECK SEND THE WORDS YOU APPROVE'
	);
	await expect(rows.nth(3).locator('.meta .not-tv')).toHaveText(
		'NOVELS · A TOKEN OF YOURS SENDS WHAT YOU READ'
	);
	// A TV's words are there for a TV alone.
	await expect(rows.nth(3).locator('.meta .tv-only')).toBeHidden();
	await expect(rows.nth(3).getByRole('button', { name: 'ADD TOKEN' })).toBeVisible();
	// The e2e server has no app keys: no SIGN IN to offer.
	await expect(rows.nth(1).locator('.meta')).toHaveText(
		'THE APP ISN’T REGISTERED · SEE DOC/SECRETS.MD'
	);
	await expect(page.getByRole('link', { name: 'SIGN IN →' })).toHaveCount(0);
	// What each takes, once on its row: MAL is never looked for on a film or show.
	await expect(rows.locator('.takes')).toHaveText([
		'COMICS AND ANIME',
		'COMICS AND ANIME · NEVER FILMS OR SHOWS'
	]);
});

/**
 * Ranobe's token typed here is checked with Ranobe before it is kept. The e2e
 * server reaches no catalogue, so the check finds Ranobe not answering: the
 * form says so and nothing is kept, which is also why this shared server's
 * database is left as it was.
 */
test('a Ranobe token is checked before it is kept: Ranobe not answering keeps nothing', async ({
	page
}) => {
	await page.goto('/settings?section=catalogues#ranobe');
	await hydrated(page);
	const row = page.locator('.acct.ranobe');
	await expect(page.locator('#ranobe-token')).toHaveCount(0);
	await row.getByRole('button', { name: 'ADD TOKEN' }).click();
	const field = page.locator('#ranobe-token');
	await expect(field).toHaveAttribute('type', 'password');
	const save = page.locator('form[action="?/ranobeToken"]').getByRole('button', { name: 'SAVE' });
	await expect(save).toBeDisabled();
	await field.fill('plant-ranobe-typed-e2e-zzzz');
	const answered = page.waitForResponse(
		(r) => r.url().includes('/settings?/ranobeToken') && r.request().method() === 'POST'
	);
	await save.click();
	await answered;
	await expect(page.getByText("RANOBE DIDN'T ANSWER · NOTHING SAVED")).toBeVisible();
	await expect(row.locator('.name')).toHaveText('No token');
	// Nothing was kept: a fresh load says the same.
	await page.reload();
	await expect(page.locator('.acct.ranobe .name')).toHaveText('No token');
});

/**
 * Kumiko's token and deck are kept without a check (nothing reads a token's
 * decks), so a half is refused here, before anything is written. The whole
 * pair is not saved on this shared server: WORDS on every flow file beside
 * this one would then send.
 */
test('KUMIKO asks for a token and a deck, and SAVE waits for both', async ({ page }) => {
	await page.goto('/settings?section=catalogues#kumiko');
	await hydrated(page);
	const row = page.locator('#kumiko');
	await expect(page.locator('#kumiko-token')).toHaveCount(0);
	await row.getByRole('button', { name: 'ADD TOKEN' }).click();
	await expect(page.locator('#kumiko-token')).toHaveAttribute('type', 'password');
	const save = page.locator('form[action="?/kumiko"]').getByRole('button', { name: 'SAVE' });
	await expect(save).toBeDisabled();
	await page.locator('#kumiko-token').fill('plant-kumiko-typed-e2e-yyyy');
	await expect(save).toBeDisabled();
	await page.locator('#kumiko-deck').fill('plant-deck');
	await expect(save).toBeEnabled();
	// Posted with the deck emptied again, as a page without its own check would: refused, nothing kept.
	const answer = await page.evaluate(async () => {
		const body = new FormData();
		body.set('token', 'plant-kumiko-typed-e2e-yyyy');
		body.set('deck', ' ');
		const r = await fetch('/settings?/kumiko', {
			method: 'POST',
			headers: { 'x-sveltekit-action': 'true' },
			body
		});
		return r.json();
	});
	expect(answer).toMatchObject({ type: 'failure', status: 422 });
	await page.getByRole('button', { name: 'CANCEL' }).last().click();
	await expect(page.locator('#kumiko-token')).toHaveCount(0);
	await page.reload();
	await expect(page.locator('#kumiko .name')).toHaveText('No token');
});

test('a sign-in that came back refused says so, and changes nothing', async ({ page }) => {
	await page.goto('/settings?signin=refused&service=anilist');
	await expect(page.getByText('ANILIST SIGN-IN CANCELLED')).toBeVisible();
});

test('a sign-in whose answer was lost with the tab is not called failed', async ({ page }) => {
	// What the way back sends when the relay lost its post (takeover.ts): the
	// account may have been kept, so the band names the service and says it is
	// not known. Self-hosted, the words are the workstation's.
	await page.goto('/settings?signin=unsure&service=anilist');
	const band = page.locator('.band').filter({ hasText: 'ANILIST' });
	await expect(band).toBeVisible();
	await expect(band.locator('.title')).toHaveText('ANILIST · NOTHING CHANGED');
	await expect(band.locator('.detail')).toHaveText('THE WORKSTATION DID NOT ANSWER');
	await expect(page.getByText('SIGN-IN FAILED')).toHaveCount(0);
});

test('a sign-in asked for with no app says, in the self-hosted app, where its keys go', async ({
	page
}) => {
	await page.goto('/settings?signin=unconfigured&service=mal');
	const band = page.locator('.band', { hasText: 'MAL ISN’T SET UP' });
	await expect(band).toContainText('ITS APP KEYS AREN’T IN .ENV · DOC/SECRETS.MD');
	await expect(page.getByText('SIGN-IN IS IN THE SELF-HOSTED APP')).toHaveCount(0);
});
