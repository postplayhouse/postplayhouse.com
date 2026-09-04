<script lang="ts" module>
	import { marked, Renderer } from "marked"
	import { onMount } from "svelte"
	marked.setOptions({ smartypants: true })

	function escapeHtml(value: string) {
		return value
			.replaceAll("&", "&amp;")
			.replaceAll("<", "&lt;")
			.replaceAll(">", "&gt;")
			.replaceAll('"', "&quot;")
			.replaceAll("'", "&#39;")
	}

	function safeUrl(url: string | null) {
		if (url === null) return false
		if (!url || /[\u0000-\u0020\u007f-\u009f\s]/u.test(url)) return false
		if (/^[\\/]{2}/.test(url)) return false

		// Only interpret a literal, unencoded first path segment as a possible
		// scheme. Entity/percent encoding and backslashes here are ambiguous after
		// HTML parsing or browser URL normalization, so reject them conservatively.
		const prefix = url.split(/[/?#]/, 1)[0]
		if (/[&%\\]/.test(prefix)) return false
		const scheme = prefix.match(/^([a-z][a-z\d+.-]*):/i)?.[1]
		if (scheme)
			return ["http", "https", "mailto", "tel"].includes(scheme.toLowerCase())
		return !prefix.includes(":")
	}

	export function renderMarkdown(source = "", allowHtml = true) {
		if (allowHtml) return marked.parse(source)

		const renderer = new Renderer()
		renderer.html = (html) => escapeHtml(html)
		const link = renderer.link.bind(renderer)
		const image = renderer.image.bind(renderer)
		renderer.link = (href, title, text) =>
			safeUrl(href) ? link(href, title, text) : text
		renderer.image = (href, title, text) =>
			safeUrl(href) ? image(href, title, text) : escapeHtml(text)
		return marked.parse(source, { renderer })
	}
</script>

<script lang="ts">
	let { source, allowHtml = true }: { source?: string; allowHtml?: boolean } =
		$props()
	let markdown = $derived(renderMarkdown(source, allowHtml))
	let hydrated = $state(false)

	onMount(() => {
		hydrated = true
	})
</script>

<div class="via-markdown">
	{#if hydrated}
		{@html markdown}
	{:else}
		{@html markdown}
	{/if}
</div>
