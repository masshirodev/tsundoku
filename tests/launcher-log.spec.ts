import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { follow, LAST, Log, stamp } from '../ops/release/launcher/log.ts';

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

	it('keeps a child’s last half line and half a character when it is flushed, once', () => {
		const file = join(dir, 'e.log');
		const log = new Log(file, { now: () => at });
		log.write('INFO', Buffer.from('up'));
		log.write('ERROR', Buffer.from('it died of '));
		log.write('ERROR', Buffer.from('\u3042').subarray(0, 2));
		for (let twice = 0; twice < 2; twice++) {
			log.flush('INFO');
			log.flush('ERROR');
		}
		expect(readFileSync(file, 'utf8').split('\n').filter(Boolean)).toEqual([
			'2026-10-30T18:03:23.487Z INFO  up',
			'2026-10-30T18:03:23.487Z ERROR it died of \ufffd'
		]);
	});

	it('holds a child’s last lines whole, however its output was cut, and not the launcher’s own', () => {
		const log = new Log(join(dir, 'h.log'), { now: () => at });
		log.line('INFO', '--- starting');
		for (let i = 0; i < LAST; i++) log.write('INFO', `line ${i}\n`);
		const bytes = Buffer.from('no \u3042 here\n');
		log.write('ERROR', bytes.subarray(0, 4));
		log.write('ERROR', bytes.subarray(4));
		log.write('ERROR', 'cut');
		log.flush('ERROR');
		expect(log.last).toEqual([
			...Array.from({ length: LAST - 2 }, (_, i) => `line ${i + 2}`),
			'no \u3042 here',
			'cut'
		]);
	});

	/** A real child running [code], followed into a log of its own; its lines without their times. */
	const followed = (name: string, code: string) => {
		const file = join(dir, name);
		const log = new Log(file);
		return new Promise<string[]>((ok) => {
			const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
			follow(child, log, (c) => {
				log.line('INFO', `stopped (${c})`);
				ok(
					readFileSync(file, 'utf8')
						.split('\n')
						.filter(Boolean)
						.map((l) => l.slice(25))
				);
			});
		});
	};

	it('has a crash’s last words, cut short, before the line that says it stopped', async () => {
		expect(
			await followed(
				'f.log',
				`require('node:fs').writeSync(2, 'one\\nout of mem'); process.exit(3);`
			)
		).toEqual(['ERROR one', 'ERROR out of mem', 'INFO  stopped (3)']);
	});

	it('does not wait for a process the child left behind holding its pipes', async () => {
		const began = Date.now();
		const said = await followed(
			'g.log',
			`require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit' }).unref();
			require('node:fs').writeSync(1, 'last'); process.exit(0);`
		);
		expect(said).toEqual(['INFO  last', 'INFO  stopped (0)']);
		expect(Date.now() - began).toBeLessThan(3500);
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
