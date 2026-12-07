// Stands in for SvelteKit's `$app/forms`, which only exists inside a Kit build
// (as app-paths.ts does for `$app/paths`). `deserialize` is Kit's own: an
// action's answer is JSON whose `data` is devalue-encoded. The app has no
// custom transport, so there are no decoders to pass.
import * as devalue from 'devalue';

export function deserialize(result: string) {
	const parsed = JSON.parse(result);
	if (parsed.data) parsed.data = devalue.parse(parsed.data);
	return parsed;
}
