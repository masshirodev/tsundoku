/**
 * `use:onScreen={() => …}`: calls back once, the first time the element comes
 * within a screen's reach, then forgets it (doc/BROWSE.md, "Icons").
 *
 * A list of extensions draws every row it has, 800 and more once a big
 * repository is added, and each row's icon is a request. In the web edition
 * that request is the tab's own server's, which answers them in turn, so 150
 * icons at once kept a navigation, an INSTALL and SAVE A REPORT waiting half
 * a minute and more. Only the rows near the screen ask.
 *
 * One observer serves every element, and a browser without one (none the app
 * supports) shows everything at once, as before.
 */
const MARGIN = '400px 0px';

let shared: IntersectionObserver | null = null;
const waiting = new Map<Element, () => void>();

function observer(): IntersectionObserver {
	shared ??= new IntersectionObserver(
		(entries) => {
			for (const e of entries) {
				if (!e.isIntersecting) continue;
				const seen = waiting.get(e.target);
				waiting.delete(e.target);
				shared?.unobserve(e.target);
				seen?.();
			}
		},
		{ rootMargin: MARGIN }
	);
	return shared;
}

export function onScreen(node: Element, seen: () => void) {
	if (typeof IntersectionObserver === 'undefined') {
		seen();
		return {};
	}
	waiting.set(node, seen);
	observer().observe(node);
	return {
		destroy() {
			if (waiting.delete(node)) shared?.unobserve(node);
		}
	};
}
