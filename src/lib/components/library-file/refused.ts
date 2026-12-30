import type { Edition } from '$lib/library/start';
import type { Refusal } from '$lib/library-file/refusal';
import { m } from '$lib/paraglide/messages';
import { upper } from '$lib/i18n/format';
import { line, size } from './words';

/**
 * A refusal as the pick screen and the file's own page say it (board C9, P5):
 * what is wrong, the file's sentence, what to do. `how` is whether the page
 * offers the way to update this one.
 */
export type Refused = { a: string; b: string; c: string; how?: true };

export function refusedWords(
	refusal: Refusal | { reason: 'no-room' } | { reason: 'neither' } | { reason: 'gone' },
	file: { name: string; bytes: number },
	on: Edition,
	ours: string
): Refused {
	const b = (...what: string[]) => line(upper(file.name), ...what, m.refused_nothing());
	const again = m.refused_cut_do();
	switch (refusal.reason) {
		case 'neither':
		case 'not-a-library-file':
			return {
				a: m.refused_neither(),
				b: b(size(file.bytes)),
				c: m.refused_neither_do({ file: '.tsundoku', backup: '.tachibk', zip: '.zip' })
			};
		// The file is written as it is made, so how much there was isn't in it.
		case 'cut-short':
			return {
				a: m.refused_cut(),
				b: b(m.refused_cut_what({ size: size(refusal.got) })),
				c: again
			};
		case 'newer':
			return {
				a: m.refused_newer(),
				b: b(
					refusal.app
						? m.refused_newer_what({ theirs: refusal.app, ours })
						: m.refused_newer_plain({ ours })
				),
				c:
					on === 'local'
						? m.refused_newer_do_local()
						: on === 'web'
							? m.refused_newer_do_web()
							: m.refused_newer_do(),
				...(on === 'self' ? { how: true as const } : {})
			};
		case 'too-large':
			return { a: m.refused_large(), b: b(m.refused_large_what()), c: again };
		case 'no-room':
			return {
				a: on === 'local' ? m.refused_room_phone() : m.refused_room(),
				b: b(size(file.bytes)),
				c: m.refused_room_do()
			};
		case 'gone':
			return { a: m.refused_gone(), b: b(), c: m.refused_gone_do() };
		default:
			return { a: m.refused_damaged(), b: b(m.refused_damaged_what()), c: again };
	}
}
