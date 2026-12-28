// Keeping concurrent requests' session rules apart.
//
// Every request gets its own rule, and a rule id must be unique among the
// session's rules or the browser refuses to add it. Ids are handed out from
// the ones not in use and given back when the request ends, so they stay
// small however long the browser runs.
//
// Two requests in flight to the same URL with the same method would each
// match the other's rule, and which rule's headers win is not defined. So
// those run one after another, in a line of src/lib/in-line.ts; requests to
// anything else run at once.

import { makeLine } from '../in-line.ts';

export class RuleIds {
	private readonly used = new Set<number>();

	/** The smallest id not in use. */
	take(): number {
		let id = 1;
		while (this.used.has(id)) id++;
		this.used.add(id);
		return id;
	}

	release(id: number): void {
		this.used.delete(id);
	}

	get inUse(): number {
		return this.used.size;
	}
}

export class KeyedQueue {
	// The queue's own line, never the module's: two services never share keys.
	private readonly line = makeLine();

	/** Runs `task` after every earlier task with the same key has settled. */
	run<T>(key: string, task: () => Promise<T>): Promise<T> {
		return this.line.run(key, task);
	}

	/** The keys with work pending: the line forgets a key once its last task settles. */
	get pending(): number {
		return this.line.size();
	}
}
