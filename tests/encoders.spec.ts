import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
	forgetEncoders,
	H264_FLAGS,
	HARDWARE_H264,
	listedEncoders,
	listedFilters,
	playerH264,
	stopEncoders,
	trial,
	type H264
} from '../src/lib/server/encoders';

/**
 * Which video encoders this ffmpeg really has (src/lib/server/encoders.ts):
 * the real binary as this machine has it, and wrappers standing in for one
 * whose answers are set (a card whose trial passes, one that never ends, a
 * build with no H.264), as the clip lane's own spec builds one.
 */
const work = mkdtempSync(join(tmpdir(), 'tsundoku-encoders-'));
const REAL = process.env.FFMPEG ?? 'ffmpeg';

/** A trial as a copy would start one: a second of picture at 1280x720, the encoder's own flags, to nothing. */
const trialArgs = (name: H264) => {
	const f = H264_FLAGS[name];
	return [
		'-nostdin',
		'-v',
		'error',
		...f.input,
		'-f',
		'lavfi',
		'-i',
		'testsrc2=s=1280x720:r=24:d=1',
		'-vf',
		f.upload.join(','),
		...f.codec('3M'),
		'-force_key_frames',
		'expr:gte(t+0.0005,(n_forced+1)*4)',
		'-f',
		'null',
		'-'
	];
};

let made = 0;
/**
 * An ffmpeg that lists [list] as its encoders, and runs a trial by the
 * encoder named in its arguments: one in [pass] exits 0, one in [hang]
 * writes its pid and never ends, anything else fails. Every call is counted.
 */
function fakeFfmpeg(o: { list: string[]; pass?: string[]; hang?: string[] }): {
	bin: string;
	calls: () => string[];
	pid: () => number;
} {
	const dir = join(work, `fake-${++made}`);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	const bin = join(dir, 'ffmpeg');
	const log = join(dir, 'calls');
	const pidFile = join(dir, 'pid');
	const cases = [
		...(o.pass ?? []).map((n) => `\t\t${n}) exit 0 ;;`),
		...(o.hang ?? []).map((n) => `\t\t${n}) echo $$ > '${pidFile}'; exec sleep 60 ;;`)
	].join('\n');
	writeFileSync(
		bin,
		[
			'#!/bin/sh',
			`echo "$*" >> '${log}'`,
			'for a in "$@"; do',
			`\t[ "$a" = -encoders ] && { printf ' V....D %s  an encoder\\n' ${o.list.join(' ') || 'none'}; exit 0; }`,
			`\t[ "$a" = -filters ] && exit 0`,
			'done',
			'for a in "$@"; do',
			'\tcase "$a" in',
			cases,
			'\tesac',
			'done',
			'exit 1',
			''
		].join('\n')
	);
	chmodSync(bin, 0o755);
	return {
		bin,
		calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
		pid: () => Number(readFileSync(pidFile, 'utf8').trim())
	};
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

afterEach(() => forgetEncoders());
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('the encoders this ffmpeg has', () => {
	it('lists what the real binary lists, once per binary', async () => {
		const first = listedEncoders(REAL);
		expect(listedEncoders(REAL)).toBe(first);
		const has = (await first)!;
		expect(has.has('aac')).toBe(true);
		const filters = (await listedFilters(REAL))!;
		expect(filters.has('scale')).toBe(true);
		expect(filters.has('format')).toBe(true);
	});

	it('answers nothing for a binary that cannot be started', async () => {
		const bin = join(work, 'no-such-ffmpeg');
		expect(await listedEncoders(bin)).toBeNull();
		expect(await listedFilters(bin)).toBeNull();
		expect(await playerH264(trialArgs, bin)).toBeNull();
	});

	it('takes a listed card only once its trial passes: here every listed one fails, and the player gets libx264', async () => {
		const has = (await listedEncoders(REAL))!;
		const cards = HARDWARE_H264.filter((n) => has.has(n));
		const pick = await playerH264(trialArgs, REAL);
		// Each listed card's own trial, as the pick ran it (the answers are kept per binary).
		const passed = await Promise.all(cards.map((n) => trial(n, trialArgs(n), REAL)));
		const card = cards.find((_, i) => passed[i]);
		expect(pick).toBe(card ?? (has.has('libx264') ? 'libx264' : 'libopenh264'));
		// What this machine answered, for the record: a card here would be news.
		console.info(
			`listed cards: ${cards.join(', ') || 'none'}; passed: ${cards.filter((_, i) => passed[i]).join(', ') || 'none'}; pick: ${pick}`
		);
	}, 60_000);

	it('takes the first card in its order whose trial passes, before libx264', async () => {
		const both = fakeFfmpeg({
			list: ['libx264', 'h264_vaapi', 'h264_nvenc'],
			pass: ['h264_vaapi', 'h264_nvenc']
		});
		expect(await playerH264(trialArgs, both.bin)).toBe('h264_nvenc');
		const one = fakeFfmpeg({
			list: ['libx264', 'h264_qsv', 'h264_vaapi'],
			pass: ['h264_vaapi']
		});
		expect(await playerH264(trialArgs, one.bin)).toBe('h264_vaapi');
		// The trial ran the card's own arguments: its device and its upload.
		const vaapi = one.calls().find((c) => c.includes('-c:v h264_vaapi'))!;
		expect(vaapi).toContain('-vaapi_device /dev/dri/renderD128');
		expect(vaapi).toContain('format=nv12,hwupload');
		expect(vaapi).toContain('-force_key_frames');
		// One trial per card per binary: a second pick asks nothing again.
		const before = one.calls().length;
		expect(await playerH264(trialArgs, one.bin)).toBe('h264_vaapi');
		expect(one.calls().length).toBe(before);
	});

	it('falls to libx264, then libopenh264, then nothing, and never to VP9', async () => {
		const failing = fakeFfmpeg({ list: ['libx264', 'libopenh264', 'h264_nvenc'] });
		expect(await playerH264(trialArgs, failing.bin)).toBe('libx264');
		const lgpl = fakeFfmpeg({ list: ['libopenh264', 'libvpx-vp9'] });
		expect(await playerH264(trialArgs, lgpl.bin)).toBe('libopenh264');
		const none = fakeFfmpeg({ list: ['libvpx-vp9', 'libx265'] });
		expect(await playerH264(trialArgs, none.bin)).toBeNull();
		// No card listed: no trial ran.
		expect(lgpl.calls().every((c) => c.includes('-encoders'))).toBe(true);
	});

	it('kills a trial that never ends by its child, and counts it failed', async () => {
		const hung = fakeFfmpeg({ list: ['libx264', 'h264_qsv'], hang: ['h264_qsv'] });
		const started = Date.now();
		expect(await trial('h264_qsv', trialArgs('h264_qsv'), hung.bin, 500)).toBe(false);
		expect(Date.now() - started).toBeLessThan(5000);
		const pid = hung.pid();
		await expect.poll(() => alive(pid)).toBe(false);
		expect(() => process.kill(pid, 0)).toThrow();
		// Its answer is kept: the pick takes libx264 without trying it again.
		expect(await playerH264(trialArgs, hung.bin)).toBe('libx264');
		expect(hung.calls().filter((c) => c.includes('h264_qsv')).length).toBe(1);
	});

	it('ends a trial still running when the server stops, and asks again next time', async () => {
		const hung = fakeFfmpeg({ list: ['libx264', 'h264_amf'], hang: ['h264_amf'] });
		const pick = playerH264(trialArgs, hung.bin);
		await expect.poll(() => existsSync(join(hung.bin, '..', 'pid'))).toBe(true);
		const pid = hung.pid();
		expect(alive(pid)).toBe(true);
		stopEncoders();
		await expect.poll(() => alive(pid)).toBe(false);
		// The trial cut short failed, so this pick took libx264; a new pick asks the card again.
		expect(await pick).toBe('libx264');
		rmSync(join(hung.bin, '..', 'pid'));
		const again = playerH264(trialArgs, hung.bin);
		await expect.poll(() => existsSync(join(hung.bin, '..', 'pid'))).toBe(true);
		stopEncoders();
		expect(await again).toBe('libx264');
		expect(hung.calls().filter((c) => c.includes('h264_amf')).length).toBe(2);
	});

	it('names what each encoder writes exactly, as a browser is asked about it', () => {
		for (const [name, f] of Object.entries(H264_FLAGS)) {
			expect(f.string, name).toMatch(/^avc1\.[0-9A-F]{6}$/);
			const args = f.codec('3M');
			expect(args.slice(0, 2), name).toEqual(['-c:v', name]);
			// Key frames only where the copy forces them.
			expect(args, name).toContain('-g');
		}
		expect(H264_FLAGS.libx264.string).toBe('avc1.64002A');
		expect(H264_FLAGS.libx264.codec('6M')).toEqual(
			expect.arrayContaining([
				'-profile:v',
				'high',
				'-level',
				'4.2',
				'-maxrate',
				'6M',
				'-bufsize',
				'12M'
			])
		);
	});
});
