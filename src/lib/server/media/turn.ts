/**
 * One media job at a time in a tab: an episode kept, a sheet of its frames
 * drawn, a picture taken. Each holds a decoder or megabytes of slices, and the
 * spike measured one process at 1.5 to 1.7 GB for a sheet alone (doc/PARITY.md,
 * "ffmpeg's jobs, without ffmpeg"), so two at once is what a tab can't afford.
 * Its only import is in-line.ts, which imports nothing and which the Node
 * server loads anyway for its senders, so a self-hosted server that never
 * keeps one loads nothing more with it. The turn is a line of its own, never
 * the comics' (archive/cache.ts): an unpack never waits behind an episode.
 */
import { makeLine } from '../../in-line.ts';

const turn = makeLine();

/** Runs [job] once every job asked before it has finished, failed or not. */
export function inTurn<T>(job: () => Promise<T>): Promise<T> {
	return turn.run('media', job);
}
