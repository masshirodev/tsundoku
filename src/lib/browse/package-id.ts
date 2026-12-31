/**
 * A package or a source id, as a form, a band's URL or an icon's address may
 * carry one: an extension's package or a Mihon source's numeric id, or an
 * LNReader plugin's `ln:<id>`. `|` and `,` are in neither, which is what
 * EXTENSIONS SELECT's facts' encoding rests on (`select-band.ts`).
 *
 * Said once, here, for every route that takes one: SELECT's band and its
 * presses (`browse/extensions/`) and an extension's icon
 * (`api/browse/icon/[pkg]`), so a longer id or a new prefix reaches them all.
 * Plain, with no server import, since SELECT's band reads it in the client.
 */
export const PACKAGE_ID = /^(ln:)?[A-Za-z0-9._-]{1,200}$/;
