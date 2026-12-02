import { test } from './fixtures';
import { reshapeCase, reshapeSetup, reshapeUse } from './helpers/strip-reshape';

/**
 * A key's glide on the strip survives a reshape that shortens the document
 * under it (doc/READER.md, "A page still guessing its size"; c1207).
 *
 * Every page still guessing wears the last shape learned. Asura opens each
 * chapter with a wide 1200 × 800 banner and fills it with 800 × ~15,000
 * strips, so the next chapter's banner arriving turns every guessing page,
 * above the page being read and below it, from a strip's shape into a
 * banner's. The document then ends above the scroll position, and the browser
 * pulls the window back to its new bottom before the strip keeps its place.
 * The place was kept, but a ↓ glide in flight was told the move as the
 * screen saw it, pull included, kept an aim past the end and rode to the
 * bottom of the strip: from the middle of a chapter to the next one's last
 * page, in one frame. The owner met it twice in Firefox (2026-12-01).
 *
 * The banner is held until the glide is under way, then let go, so the
 * reshape lands inside the glide. In Firefox, where the
 * owner met it; its twin, `browse-strip-reshape.e2e.ts`, runs them in Chromium.
 */

test.use({ ...reshapeUse, browserName: 'firefox' });
test.beforeEach(({ context }) => reshapeSetup(context));

test('a ↓ glide stays in its chapter when the next chapter’s banner shortens the strip under it', ({
	page
}) => reshapeCase(page));
