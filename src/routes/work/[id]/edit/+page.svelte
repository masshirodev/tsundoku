<script lang="ts">
	import EditPage from '$lib/components/series-edit/EditPage.svelte';

	/** The form's own answer is read here only without script, as the series' page does. */
	let { data, form } = $props();
	const refused = $derived(form && 'refusals' in form ? (form.refusals ?? []) : []);
</script>

<!-- Another Work under this id is another page, with nothing of this one's typed. -->
{#key `${data.series.id}-${data.work.made}`}
	<EditPage view={data} {refused} />
{/key}
