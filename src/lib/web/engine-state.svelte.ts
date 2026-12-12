// The engine's state, for the screens of any tab: what web/boot.js last put
// on the window, and one clock for the seconds a wait counts.
import { engineWait, type EngineNow, type EngineWait } from './engine-state.ts';

class EngineState {
	now = $state.raw<EngineNow | null>(null);

	constructor() {
		// The web edition's alone: nothing sets it, or says so, anywhere else.
		if (!__WEB_EDITION__ || typeof window === 'undefined') return;
		const read = () =>
			(this.now =
				(window as unknown as { __tsundokuEngine?: EngineNow | null }).__tsundokuEngine ?? null);
		read();
		addEventListener('tsundoku:engine', read);
	}

	/** Whether the engine is still starting, whoever waits. */
	get starting(): boolean {
		return this.now?.state === 'starting';
	}
}

export const engineState = new EngineState();

/**
 * One page's wait on a source, begun when it asked. `on` is what the page
 * draws, null once it has its answer or when it is not the engine it waits for.
 */
export class SourceWait {
	#began = $state<number | null>(null);
	on = $derived<EngineWait | null>(
		this.#began === null ? null : engineWait(engineState.now, this.#began)
	);

	start(): void {
		this.#began = Date.now();
	}
	stop(): void {
		this.#began = null;
	}
}
