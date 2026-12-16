/**
 * A row id far above the table's own, for a spec that writes its own series or
 * episode into a shared test database. SQLite gives a deleted row's id out
 * again (a table without AUTOINCREMENT takes the largest id plus one), and the
 * server keeps an episode's videos by its entry id for ten minutes (`resolved`
 * in src/lib/server/anime/streams.ts): an episode written after another was
 * deleted, here or in another spec, would otherwise be served the deleted one's
 * servers.
 */
export const ownId = () => 1_000_000_000 + Math.floor(Math.random() * 1_000_000_000);
