// The made-up site and repository the emulator reads (README.md):
//   node site.mjs <the folder make.sh wrote> [port]
// Each request is said on a line of its own, with what let it through.
import { createServer } from 'node:http';
import { deflateSync, crc32 } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';

const folder = process.argv[2];
const PAGES = 4;
const CHAPTERS = 6;

/** A PNG of noise, `width` wide, so a chapter weighs something and a page says which it is. */
const pictures = new Map();
function picture(name, width, height = 1000) {
	if (pictures.has(name)) return pictures.get(name);
	const raw = Buffer.alloc((width * 3 + 1) * height);
	let x = 1;
	for (let i = 0; i < raw.length; i++) {
		x = (x * 1103515245 + 12345) & 0x7fffffff;
		raw[i] = i % (width * 3 + 1) === 0 ? 0 : x >> 16;
	}
	const chunk = (type, data) => {
		const out = Buffer.alloc(12 + data.length);
		out.writeUInt32BE(data.length, 0);
		out.write(type, 4, 'latin1');
		data.copy(out, 8);
		out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
		return out;
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(width, 0);
	head.writeUInt32BE(height, 4);
	head.set([8, 2, 0, 0, 0], 8);
	const png = Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', head),
		chunk('IDAT', deflateSync(raw, { level: 1 })),
		chunk('IEND', Buffer.alloc(0))
	]);
	pictures.set(name, png);
	return png;
}

/** What a page of the site says, under /plain and /checked alike. */
function site(path) {
	if (path === '/list') return '/s/1|Lantern Bay\n/s/2|Paper Moths\n';
	if (/^\/s\/\d$/.test(path))
		return Array.from(
			{ length: CHAPTERS },
			(_, i) => `${path}/c/${CHAPTERS - i}|Chapter ${CHAPTERS - i}\n`
		).join('');
	const chapter = /^\/s\/(\d)\/c\/(\d+)$/.exec(path);
	if (chapter)
		return Array.from({ length: PAGES }, (_, i) => `/img/${chapter[2]}-${i + 1}.png|\n`).join('');
	const image = /^\/img\/(\d+)-(\d+)\.png$/.exec(path);
	return image ? picture(path, 700 + Number(image[1]) * 10 + Number(image[2])) : null;
}

/**
 * The check: 403 and a page that earns a clearance by script, for the browser
 * that ran it and no other, as Cloudflare's does. `mode` says how: `alone` by
 * itself after a second, `tap` once its button is pressed, `never` not at all,
 * and `leave` goes to this machine's address instead, which the app refuses.
 * `GET /mode?is=tap` changes it, and forgets every clearance given.
 */
/** `GET /slow?ms=800`: how long each picture takes from now on, to stop a copy midway. */
let slow = 0;
let mode = 'alone';
let given = new Map();
const checkPage = (back) => `<!doctype html><meta name="viewport" content="width=device-width">
<title>Just a moment...</title><body style="font:20px sans-serif;padding:40px">
<p>Checking your browser.</p>${mode === 'tap' ? '<button id="ok" style="font-size:32px;padding:30px">I AM A PERSON</button>' : ''}
<script>
const saw = (words) => fetch('/saw?' + new URLSearchParams(words));
saw({ bridge: ['tsundokuNative', 'TsundokuTV'].filter((n) => n in window).join(), cookies: document.cookie });
// What it may not reach, tried (10.0.2.2 is this machine, as a computer on the reader's network would be).
const frame = (src) => document.body.append(Object.assign(document.createElement('iframe'), { src, hidden: true }));
new Image().src = 'http://10.0.2.2:8791/leak?by=image';
fetch('http://10.0.2.2:8791/leak?by=fetch', { mode: 'no-cors' }).catch(() => {});
frame('http://10.0.2.2:8791/leak?by=frame');
frame('https://local.tsundoku.invalid/');
fetch('https://local.tsundoku.invalid/server/files.json', { mode: 'no-cors' }).then((r) => saw({ local: r.type }), () => saw({ local: 'nothing' }));
saw({ window: String(window.open('/saw?window=opened')) });
navigator.serviceWorker?.register('/sw.js').then(() => saw({ worker: 'registered' }), () => saw({ worker: 'refused' }));
${mode === 'leave' ? "setTimeout(() => (location.href = 'http://10.0.2.2:8791/leak?by=leaving'), 500);" : ''}
const pass = () => fetch('/clear', { method: 'POST' }).then(() => location.replace(${JSON.stringify(back)}));
${mode === 'alone' ? 'setTimeout(pass, 1000);' : mode === 'tap' ? "document.getElementById('ok').onclick = pass;" : ''}
</script>`;

const server = createServer((req, res) => {
	const url = new URL(req.url ?? '/', 'http://x');
	const path = url.pathname;
	const ua = req.headers['user-agent'] ?? '';
	const cookies = req.headers.cookie ?? '';
	const say = (status, what = '') =>
		console.log(
			`${new Date().toISOString().slice(11, 19)} ${req.method} ${req.url} ${status} ${what}`
		);
	const send = (status, type, body, headers = {}) =>
		res.writeHead(status, { 'content-type': type, ...headers }).end(body);

	if (path === '/mode') {
		mode = url.searchParams.get('is') ?? mode;
		given = new Map();
		say(200, `the check is now: ${mode}`);
		return send(200, 'text/plain', mode);
	}
	if (path === '/slow') {
		slow = Number(url.searchParams.get('ms') ?? 0);
		say(200, `a picture now takes ${slow} ms`);
		return send(200, 'text/plain', String(slow));
	}
	if (path === '/saw') {
		say(200, 'what the check page saw');
		return send(200, 'text/plain', '');
	}
	if (path === '/leak') {
		say(200, '*** REACHED FROM THE CHECK PAGE ***');
		return send(200, 'text/html', '');
	}
	if (path === '/sw.js') {
		say(200, 'the check page’s service worker');
		return send(200, 'text/javascript', '');
	}
	if (path === '/clear') {
		const word = Math.random().toString(36).slice(2);
		given.set(word, ua);
		say(200, `cleared for ${ua}`);
		return send(200, 'text/plain', '', {
			'set-cookie': `cf_clearance=${word}; Path=/; Max-Age=3600; HttpOnly`
		});
	}
	if (path === '/script') {
		say(200, 'the WebView source’s page');
		return send(
			200,
			'text/html',
			`<!doctype html><script>madeUp.say(${JSON.stringify(site('/list'))})</script>`
		);
	}
	if (path === '/jar') {
		// Names alone, as the extension says them: a value is never written down.
		const names = cookies.split('; ').flatMap((c) => c.split('=')[0] || []);
		say(200, `the jar source’s page was sent: ${names.join(' ') || 'nothing'}`);
		return send(
			200,
			'text/html',
			`<!doctype html><script>madeUp.say(${JSON.stringify(names.join(' ') || 'nothing')})</script>`
		);
	}
	const at = /^\/(plain|checked)(\/.*)$/.exec(path);
	if (at) {
		const body = site(at[2]);
		const word = /cf_clearance=(\w+)/.exec(cookies)?.[1];
		if (at[1] === 'checked' && (!word || given.get(word) !== ua)) {
			say(403, word ? `a clearance given to another browser: ${ua}` : 'no clearance');
			return send(403, 'text/html', checkPage(req.url), { server: 'cloudflare' });
		}
		say(body ? 200 : 404, at[1] === 'checked' ? 'cleared' : '');
		const answer = () =>
			send(body ? 200 : 404, Buffer.isBuffer(body) ? 'image/png' : 'text/plain', body ?? '');
		return void (slow && Buffer.isBuffer(body) ? setTimeout(answer, slow) : answer());
	}
	const file = join(folder, 'repo', normalize(path));
	if (path.startsWith('/good/') && existsSync(file)) {
		say(200);
		return send(200, 'application/octet-stream', readFileSync(file));
	}
	say(404);
	send(404, 'text/plain', '');
});
server.listen(Number(process.argv[3] ?? 0), '127.0.0.1', () =>
	console.log(`the made-up site is on ${server.address().port}`)
);
