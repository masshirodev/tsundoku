// Stands in for SvelteKit's `$app/navigation` virtual module, which only
// exists inside a Kit build (as app-paths.ts does for `$app/paths`). It is here
// so a spec can render a component that imports it: the server's render runs no
// handler and no onMount, so a call is a mistake in the spec, and says so.
const none = (name: string) => () => {
	throw new Error(`$app/navigation's ${name} was called in a unit spec`);
};
export const goto = none('goto');
export const invalidateAll = none('invalidateAll');
