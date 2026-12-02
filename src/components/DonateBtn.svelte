<script lang="ts">
	/**
	 * A Donate button that opens the box office donation page, which links back
	 * to the page the donor came from when they are done.
	 */
	import type { Snippet } from "svelte"
	import { page } from "$app/state"

	let { children }: { children?: Snippet } = $props()

	// The box office accepts return_to only for postplayhouse.com URLs, and
	// prerendering has no real origin, so name the live site directly.
	const href = $derived(
		`https://boxoffice.postplayhouse.com/simple-donation?return_to=${encodeURIComponent(
			`https://postplayhouse.com${page.url.pathname}`,
		)}`,
	)
</script>

<div class="my-8 flex items-center justify-center">
	<a {href} class="btn btn-p inline-block"
		>{#if children}{@render children()}{:else}Donate Online Now{/if}</a
	>
</div>
