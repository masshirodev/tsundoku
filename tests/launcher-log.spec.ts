import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Log, stamp } from '../ops/release/launcher/log.ts';

const dir = mkdtempSync(join(tmpdir(), 'tsundoku-log-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const at = new Date('2026-10-30T18:03:23.487Z');

describe('the bundle’s logs', () => {
	it('stamps every line with when and how loud', () => {
		expect(stamp(at, 'INFO', 'Listening')).toBe('2026-10-30T18:03:23.487Z INFO  Listening\n');
		expect(stamp(at, 'ERROR', 'no')).toBe('2026-10-30T18:03:23.487Z ERROR no\n');
	});

	it('stamps a child’s output line by line, keeping a half line for the next chunk', () => {
		const file = join(dir, 'a.log');
		const log = new Log(file, { now: () => at });
		log.write('INFO', 'one\r\ntw');
		log.write('INFO', 'o\n');
		log.write('ERROR', 'bad\n');
		expect(readFileSync(file, 'utf8').split('\n').filter(Boolean)).toEqual([
			'2026-10-30T18:03:23.487Z INFO  one',
			'2026-10-30T18:03:23.487Z INFO  two',
			'2026-10-30T18:03:23.487Z ERROR bad'
		]);
	});

	it('keeps a character split between two chunks whole', () => {
		const file = join(dir, 'c.log');
		const log = new Log(file, { now: () => at });
		// A pipe read ends wherever it ends, here inside the first character.
		const bytes = Buffer.from('\u8b66\u544a: x\n');
		log.write('ERROR', bytes.subarray(0, 1));
		log.write('INFO', Buffer.from('\u3042\n'));
		log.write('ERROR', bytes.subarray(1));
		// A string (the launcher's own lines) goes straight through, even on a level
		// holding half a character: those bytes wait for the child's next chunk.
		log.write('ERROR', Buffer.from('\u3044').subarray(0, 2));
		log.write('ERROR', 'plain\n');
		log.write('ERROR', Buffer.concat([Buffer.from('\u3044').subarray(2), Buffer.from('\n')]));
		expect(readFileSync(file, 'utf8').split('\n').filter(Boolean)).toEqual([
			'2026-10-30T18:03:23.487Z INFO  \u3042',
			'2026-10-30T18:03:23.487Z ERROR \u8b66\u544a: x',
			'2026-10-30T18:03:23.487Z ERROR plain',
			'2026-10-30T18:03:23.487Z ERROR \u3044'
		]);
	});

	it('rotates before a file passes its size, keeping a few old ones', () => {
		const file = join(dir, 'b.log');
		const log = new Log(file, { max: 200, keep: 2, now: () => at });
		for (let i = 0; i < 20; i++) log.line('INFO', `line ${i} ${'x'.repeat(20)}`);
		expect(readFileSync(file).length).toBeLessThanOrEqual(200);
		expect(existsSync(`${file}.1`)).toBe(true);
		expect(existsSync(`${file}.2`)).toBe(true);
		expect(existsSync(`${file}.3`)).toBe(false);
		// The newest lines are in the live file; .1 holds the ones just before.
		expect(readFileSync(file, 'utf8')).toContain('line 19');
	});

	it('counts a line’s size in bytes, so multi-byte lines rotate in time too', () => {
		const file = join(dir, 'd.log');
		// 52 characters a line but 92 bytes: two fit under 150 in length, not on disk.
		const log = new Log(file, { max: 150, keep: 2, now: () => at });
		const text = '\u3042'.repeat(20);
		log.line('INFO', text);
		log.line('INFO', text);
		expect(readFileSync(file).length).toBe(92);
		expect(readFileSync(`${file}.1`).length).toBe(92);
	});
});
