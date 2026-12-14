import { workCovers, workEditFacts } from '$lib/server/works';
import { facePart } from '$lib/library/works';

/**
 * What a Work's edit page shows (doc/WORKS.md, "Its names and its cover"), as this
 * viewer may see it: the parts they see alone, and a cover taken from a part they
 * don't as none chosen. Nothing in it counts or names another.
 */
export function workEditView(id: number, reveal: boolean) {
	const now = workEditFacts(id, reveal);
	if (!now) return null;
	const { made, facts, cover, parts } = now;
	const face = facePart(parts) as (typeof parts)[number];
	return {
		work: {
			made,
			parts: parts.length,
			/** The part whose cover the tile wears until one is chosen. */
			face: face.seriesId,
			cover: workCovers([id], reveal).get(id) ?? null
		},
		series: {
			id,
			title: facts.title,
			kind: face.kind,
			hue: face.hue,
			cover: face.cover,
			hidden: parts.some((p) => p.hidden)
		},
		facts,
		source: null,
		cover: {
			medium: 'pages' as const,
			volumes: false,
			own: { choice: cover, label: '' },
			automatic: {
				is: face.cover === null ? ('none' as const) : ('part' as const),
				name: face.title
			},
			parts: [] as {
				entry: number;
				n: number;
				title: string;
				choice: typeof cover;
				label: string;
				automatic: { is: 'epub' | 'file' | 'page'; name: string };
			}[],
			line: ''
		}
	};
}
export type WorkEditView = NonNullable<ReturnType<typeof workEditView>>;
