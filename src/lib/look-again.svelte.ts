import { invalidateAll } from '$app/navigation';

/** Between two looks; the load itself waits a moment for the cover too. */
const AGAIN_MS = 600;

/**
 * Load the screen again while a cover it shows is on its way (doc/COVERS.md,
 * "Right after ADD"). It ends by itself: a cover's fetch ends, with one or without.
 * Called as a component starts.
 */
export function lookAgain(data: () => { coverComing: boolean }): void {
	$effect(() => {
		// Read whole, so an answer that says the same thing again starts the next wait.
		if (!data().coverComing) return;
		const t = setTimeout(() => void invalidateAll(), AGAIN_MS);
		return () => clearTimeout(t);
	});
}
