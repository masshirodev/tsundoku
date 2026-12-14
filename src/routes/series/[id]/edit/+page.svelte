<script lang="ts">
	import EditPage from '$lib/components/series-edit/EditPage.svelte';

	/** The form's own answer is read here only without script: with it, the page settles its save itself. */
	let { data, form } = $props();
	const refused = $derived(form && 'refusals' in form ? (form.refusals ?? []) : []);
</script>

<!-- A page of fields for one series: another series is another page, with nothing of this one's typed. -->
{#key data.series.id}
	<EditPage view={data} {refused} />
{/key}
