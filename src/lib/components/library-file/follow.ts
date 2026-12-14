/**
 * Asks again `ms` after the last answer came, until the returned function is
 * called. **Never on a clock**: SvelteKit drops a refresh when the next begins, so
 * where an answer takes longer than the wait (a library of thousands in a tab)
 * each ask would throw the one before away, and the page never change.
 */
export function follow(ask: () => Promise<unknown>, ms: number, most = Infinity): () => void {
	let on = true;
	let asks = 0;
	let timer: ReturnType<typeof setTimeout>;
	const next = () => {
		if (!on || asks >= most) return;
		timer = setTimeout(() => {
			asks++;
			void ask()
				.catch(() => {})
				.then(next);
		}, ms);
	};
	next();
	return () => {
		on = false;
		clearTimeout(timer);
	};
}
