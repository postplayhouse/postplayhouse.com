<script lang="ts">
	// Shows a box office policy document. The box office serves plain HTML at
	// `<path>/embed` (CORS allows only postplayhouse.com), fetched in the browser
	// so the text stays current without rebuilding this site.
	import { onMount } from "svelte"
	import { ticketsLink } from "$data/site"

	type Props = {
		/** Box office path of the full document, such as "/privacy". */
		path: string
		title: string
	}
	let { path, title }: Props = $props()

	const originalUrl = $derived(new URL(path, ticketsLink).href)

	let html: string | null = $state(null)
	let failed = $state(false)

	onMount(async () => {
		try {
			const response = await fetch(`${originalUrl}/embed`)
			if (!response.ok) throw new Error(`HTTP ${response.status}`)
			const text = await response.text()
			if (!text.trim()) throw new Error("Empty response")
			html = text
		} catch (error) {
			console.error(`Could not load ${originalUrl}/embed`, error)
			failed = true
		}
	})
</script>

<svelte:head>
	<title>Post Playhouse: {title}</title>
	<link rel="canonical" href={originalUrl} />
</svelte:head>

<div class="box-office-document via-markdown">
	<p class="mb-6 rounded-sm bg-green-100 p-3 text-sm dark:bg-green-950">
		The original document is hosted at
		<a class="link-green" href={originalUrl}>{originalUrl}</a>; it is reproduced
		below for convenience.
	</p>

	{#if html}
		<!-- Trusted: our own box office's plain HTML, fetched over HTTPS. -->
		<!-- eslint-disable-next-line svelte/no-at-html-tags -->
		{@html html}
	{:else if failed}
		<h1 class="h1">{title}</h1>
		<p>
			This document could not be loaded right now. Please read it at
			<a class="link-green" href={originalUrl}>{originalUrl}</a>.
		</p>
	{:else}
		<h1 class="h1">{title}</h1>
		<p>Loading…</p>
	{/if}
</div>

<style>
	.box-office-document :global(ul) {
		margin-block: 0.5rem;
	}

	.box-office-document :global(table) {
		/* Block display lets a wide table scroll instead of widening the page. */
		display: block;
		overflow-x: auto;
		margin-block: 1rem;
		border-collapse: collapse;
		font-size: 0.875rem;
	}

	.box-office-document :global(th),
	.box-office-document :global(td) {
		border: 1px solid rgb(0 0 0 / 20%);
		padding: 0.375rem 0.5rem;
		text-align: left;
		vertical-align: top;
	}

	:global(html.dark) .box-office-document :global(th),
	:global(html.dark) .box-office-document :global(td) {
		border-color: rgb(255 255 255 / 20%);
	}
</style>
