import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderFetcherPrivacy } from '../lib/fetcher-privacy.ts';

const page = renderFetcherPrivacy({
	assets: { css: 'site.abc.css', favicon: 'f.png' },
	fonts: '',
	updated: '2026-11-30'
});

test('the fetcher privacy page links its assets from the root, two folders down', () => {
	assert.match(page, /href="\/site\.abc\.css"/);
	assert.match(page, /href="\/f\.png"/);
});

test('it says what the fetcher handles, keeps and sends, and when', () => {
	for (const s of ['WHAT IT HANDLES', 'WHAT IT KEEPS', 'WHAT IT SENDS', 'UPDATED 2026-11-30'])
		assert.ok(page.includes(s), s);
	assert.match(page, /https:\/\/tsundoku\.lt/);
});

test('it names no person', () => {
	assert.doesNotMatch(page, /@[a-z0-9-]+\.[a-z]/i);
});
