/**
 * One media job at a time in a tab: an episode kept, a sheet of its frames
 * drawn, a picture taken. Each holds a decoder or megabytes of slices, and the
 * spike measured one process at 1.5 to 1.7 GB for a sheet alone (doc/PARITY.md,
 * "ffmpeg's jobs, without ffmpeg"), so two at once is what a tab can't afford.
 * Imports nothing, so a self-hosted server that never keeps one loads nothing
 * with it.
 */
let last: Promise<unknown> = Promise.resolve();

/** Runs [job] once every job asked before it has finished, failed or not. */
export function inTurn<T>(job: () => Promise<T>): Promise<T> {
	const run = last.then(job);
	last = run.catch(() => {});
	return run;
}
