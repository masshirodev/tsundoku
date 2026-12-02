/**
 * The picked folder as a read-only folder of the web edition's fs
 * (web/mount.js, doc/WEB-FOLDER.md "The mount"), over fake backings: a
 * directory handle's tree and a list of Files, both small. The listing calls
 * answer from the walk at once, the bytes come from the backing, every write
 * is EROFS, and a mount with no backing refuses every read.
 */
import { describe, expect, it } from 'vitest';
import { createMounts, MOUNT_ROOT } from '../../web/mount.js';

/** A fake FileSystemDirectoryHandle over `{ name: string | tree }`. */
function handle(tree: Record<string, unknown>, name = 'Comics'): FileSystemDirectoryHandle {
	return {
		kind: 'directory',
		name,
		async *entries() {
			for (const [k, v] of Object.entries(tree)) {
				if (typeof v === 'string' || v instanceof Uint8Array)
					yield [
						k,
						{
							kind: 'file',
							name: k,
							getFile: async () => new File([v as BlobPart], k, { lastModified: 1000 })
						}
					];
				else yield [k, handle(v as Record<string, unknown>, k)];
			}
		}
	} as unknown as FileSystemDirectoryHandle;
}

const at = (p: string) => `${MOUNT_ROOT}/Comics/${p}`;

describe('a mount over a directory handle', () => {
	async function mounted() {
		const m = createMounts();
		const counts = await m.give('Comics', {
			kind: 'handle',
			handle: handle({
				'Lantern Bay': { 'Ch 1.cbz': '0123456789', 'Ch 2.cbz': 'abc' },
				'.Hentoid': { 'x.json': '{}' },
				'top.txt': 'top'
			})
		});
		return { m, counts };
	}

	it('answers the listing calls at once, from the walk', async () => {
		const { m, counts } = await mounted();
		expect(counts).toEqual({ files: 4, bytes: 10 + 3 + 2 + 3 });
		expect(m.fs.existsSync(at('Lantern Bay'))).toBe(true);
		expect(m.fs.existsSync(at('nope'))).toBe(false);
		expect(m.fs.readdirSync(`${MOUNT_ROOT}/Comics`)).toEqual([
			'.Hentoid',
			'Lantern Bay',
			'top.txt'
		]);
		expect(
			(
				m.fs.readdirSync(at('Lantern Bay'), { withFileTypes: true }) as {
					name: string;
					isFile(): boolean;
				}[]
			).map((d) => [d.name, d.isFile()])
		).toEqual([
			['Ch 1.cbz', true],
			['Ch 2.cbz', true]
		]);
		const st = m.fs.statSync(at('Lantern Bay/Ch 1.cbz'))!;
		expect([st.isFile(), st.size, st.mtimeMs]).toEqual([true, 10, 1000]);
		expect(m.fs.statSync(at('gone'), { throwIfNoEntry: false })).toBeUndefined();
		expect(() => m.fs.statSync(at('gone'))).toThrow(expect.objectContaining({ code: 'ENOENT' }));
		expect(() => m.fs.readdirSync(at('top.txt'))).toThrow(
			expect.objectContaining({ code: 'ENOTDIR' })
		);
		// The mount root lists the folder by name.
		expect(m.fs.readdirSync(MOUNT_ROOT)).toEqual(['Comics']);
	});

	it('reads bytes at a position, past the end short, and whole', async () => {
		const { m } = await mounted();
		const fh = await m.fs.open(at('Lantern Bay/Ch 1.cbz'), 'r');
		const buf = new Uint8Array(4);
		expect((await fh.read(buf, 0, 3, 2)).bytesRead).toBe(3);
		expect(new TextDecoder().decode(buf.subarray(0, 3))).toBe('234');
		expect((await fh.read(buf, 0, 4, 8)).bytesRead).toBe(2);
		expect((await fh.stat()).size).toBe(10);
		await fh.close();
		expect(await m.fs.readFile(at('top.txt'), 'utf8')).toBe('top');
		const streamed = await new Response(m.fs.createReadStream(at('Lantern Bay/Ch 1.cbz'))).text();
		expect(streamed).toBe('0123456789');
		await expect(m.fs.readFile(at('Lantern Bay'))).rejects.toMatchObject({ code: 'EISDIR' });
		// A synchronous read of a picked file cannot be answered, and says so.
		expect(() => m.fs.readFileSync(at('top.txt'))).toThrow(/readFileSync/);
	});

	it('refuses every write with EROFS: nothing writes to the folder', async () => {
		const { m } = await mounted();
		for (const write of [
			() => m.fs.writeFileSync(at('new.txt')),
			() => m.fs.appendFileSync(at('top.txt')),
			() => m.fs.mkdirSync(at('dir')),
			() => m.fs.rmSync(at('top.txt')),
			() => m.fs.rmdirSync(at('Lantern Bay')),
			() => m.fs.unlinkSync(at('top.txt')),
			() => m.fs.renameSync(at('top.txt')),
			() => m.fs.copyFileSync(at('top.txt')),
			() => m.fs.cpSync(at('Lantern Bay'))
		])
			expect(write).toThrow(expect.objectContaining({ code: 'EROFS' }));
		await expect(m.fs.open(at('top.txt'), 'w')).rejects.toMatchObject({ code: 'EROFS' });
	});

	it('a file changed since the walk is a read that fails, saying so', async () => {
		const m = createMounts();
		await m.give('Comics', {
			kind: 'handle',
			handle: {
				kind: 'directory',
				name: 'Comics',
				async *entries() {
					let first = true;
					yield [
						'a.cbz',
						{
							kind: 'file',
							getFile: async () => {
								if (first) {
									first = false;
									return new File(['abc'], 'a.cbz');
								}
								throw Object.assign(new Error('changed'), { name: 'NotReadableError' });
							}
						}
					];
				}
			} as unknown as FileSystemDirectoryHandle
		});
		await expect(m.fs.readFile(at('a.cbz'))).rejects.toMatchObject({ code: 'EIO' });
		await expect(m.fs.readFile(at('a.cbz'))).rejects.toThrow(/RESCAN reads it again/);
	});
});

describe('a mount over the Files of a folder input', () => {
	it('places each file by its relative path, the folder’s own name taken off', async () => {
		const m = createMounts();
		const file = (rel: string, body: string) =>
			Object.defineProperty(new File([body], rel.split('/').pop()!), 'webkitRelativePath', {
				value: rel
			});
		await m.give('Manga', {
			kind: 'files',
			files: [file('Manga/Paper Moths/Ch 1.cbz', 'xy'), file('Manga/loose.cbz', 'z')]
		});
		expect(m.fs.readdirSync(`${MOUNT_ROOT}/Manga`)).toEqual(['Paper Moths', 'loose.cbz']);
		expect(await m.fs.readFile(`${MOUNT_ROOT}/Manga/Paper Moths/Ch 1.cbz`, 'utf8')).toBe('xy');
		expect(m.state()).toMatchObject({ name: 'Manga', readable: true, backing: 'files' });
	});

	it('loose files picked one by one sit at the top', async () => {
		const m = createMounts();
		await m.give('Files', {
			kind: 'files',
			files: [new File(['1'], 'a.cbz'), new File(['2'], 'b.epub')]
		});
		expect(m.fs.readdirSync(`${MOUNT_ROOT}/Files`)).toEqual(['a.cbz', 'b.epub']);
	});
});

describe('a mount with no backing this visit', () => {
	it('is not an empty folder: every read refuses, saying why', async () => {
		const m = createMounts();
		m.withhold('Comics', 'ask');
		expect(m.state()).toEqual({
			name: 'Comics',
			root: `${MOUNT_ROOT}/Comics`,
			readable: false,
			backing: null,
			why: 'ask'
		});
		expect(() => m.fs.readdirSync(`${MOUNT_ROOT}/Comics`)).toThrow(
			expect.objectContaining({ code: 'EACCES' })
		);
		expect(() => m.fs.statSync(at('Lantern Bay'))).toThrow(/cannot be read in this visit \(ask\)/);
		// Even with throwIfNoEntry off: an unreadable folder is not a missing file.
		expect(() => m.fs.statSync(at('x'), { throwIfNoEntry: false })).toThrow(
			expect.objectContaining({ code: 'EACCES' })
		);
		await expect(m.fs.readFile(at('x'))).rejects.toMatchObject({ code: 'EACCES' });
		await expect(m.rewalk()).rejects.toMatchObject({ code: 'EACCES' });
		// The mount root still names it, so the library knows which folder it was.
		expect(m.fs.readdirSync(MOUNT_ROOT)).toEqual(['Comics']);
	});

	it('after REMOVE there is no folder at all', () => {
		const m = createMounts();
		m.withhold('Comics', 'choose');
		m.forget();
		expect(m.fs.readdirSync(MOUNT_ROOT)).toEqual([]);
		expect(m.state().name).toBeNull();
	});
});

describe('a folder that cannot be walked again', () => {
	/** A handle that walks once, then fails as `error` names, with `permission` to answer. */
	function failsLater(error: string, permission = 'prompt'): FileSystemDirectoryHandle {
		let walks = 0;
		return {
			kind: 'directory',
			name: 'Comics',
			queryPermission: async () => permission,
			async *entries() {
				if (++walks > 1) throw Object.assign(new Error(error), { name: error });
				yield ['a.cbz', { kind: 'file', getFile: async () => new File(['ab'], 'a.cbz') }];
			}
		} as unknown as FileSystemDirectoryHandle;
	}

	it('is withheld with why, as a later visit finds it: moved, refused, ask, unreadable', async () => {
		for (const [error, permission, why] of [
			['NotFoundError', 'granted', 'moved'],
			['NotAllowedError', 'denied', 'refused'],
			['NotAllowedError', 'prompt', 'ask'],
			['SecurityError', 'prompt', 'ask'],
			['InvalidStateError', 'granted', 'unreadable']
		]) {
			const m = createMounts();
			await m.give('Comics', { kind: 'handle', handle: failsLater(error, permission) });
			expect(m.state().readable).toBe(true);
			await expect(m.rewalk()).rejects.toMatchObject({ name: error });
			expect(m.state(), error).toMatchObject({ name: 'Comics', readable: false, why });
			// Nothing reads from it now, so nothing can be marked gone by a scan.
			expect(() => m.fs.readdirSync(`${MOUNT_ROOT}/Comics`)).toThrow(
				/cannot be read in this visit/
			);
		}
	});
});
