/**
 * The OCR timer's step (doc/JAPANESE.md, "The timer"): read the waiting
 * chapters of every language pack whose OCR runs in batches (doc/LANGUAGES.md,
 * "OCR"; today Japanese, with mokuro), a batch at a time, until none wait or
 * the time is up. It names no pack: the registry answers which ones run.
 *
 *   yarn run ocr                 # what the timer runs
 *   yarn run ocr -- --batch 5    # chapters per mokuro run (default 10)
 *
 * One at a time: a lock in the scratch folder keeps a second run (a slow
 * batch outliving the timer) off the GPU. Nothing it logs is page text.
 */
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

try {
	process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
} catch {
	// No .env: the defaults.
}

const { batchPacks } = await import('../src/lib/server/languages/index.ts');
const { lockPath, scratchDir } = await import('../src/lib/server/ocr/queue.ts');
const { runTimer } = await import('../src/lib/server/ocr/timer.ts');

const BUDGET_MS = 50 * 60_000;
const flag = process.argv.indexOf('--batch');
const limit = flag >= 0 ? Number(process.argv[flag + 1]) || 10 : 10;

mkdirSync(scratchDir(), { recursive: true });
const lock = lockPath();
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
try {
	const fd = openSync(lock, 'wx');
	writeSync(fd, String(process.pid));
	closeSync(fd);
} catch {
	const holder = Number(readFileSync(lock, 'utf8'));
	if (alive(holder)) {
		console.log(`ocr: already running (pid ${holder}); next time.`);
		process.exit(0);
	}
	// Left by a run that died.
	rmSync(lock);
	const fd = openSync(lock, 'wx');
	writeSync(fd, String(process.pid));
	closeSync(fd);
}

try {
	const total = await runTimer(batchPacks(), {
		limit,
		budgetMs: BUDGET_MS,
		log: (l) => console.log(l)
	});
	console.log(
		total.chapters + total.failed === 0
			? 'ocr: nothing waiting.'
			: `ocr: ${total.chapters} chapters read, ${total.blocks} blocks, ${total.failed} failed.`
	);
} finally {
	rmSync(lock, { force: true });
}
