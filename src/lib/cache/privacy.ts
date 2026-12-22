/**
 * What must leave nothing on the device: a hidden series, anything while
 * reveal is on, anything incognito (doc/PRIVACY.md, doc/OFFLINE.md). The
 * device cache's keep functions (`$lib/cache/device`) and the outbox
 * (`mayQueue`, `$lib/cache/outbox`) ask the same question of the same facts,
 * so a caller passes what it knows and the module decides.
 *
 * Worker-safe: no `$app`, no runes.
 */
export type PrivacyFacts = { hidden?: boolean; reveal?: boolean; incognito?: boolean };

/** Whether something may be left on the device for these facts. */
export const mayLeave = (f: PrivacyFacts): boolean => !f.hidden && !f.reveal && !f.incognito;
