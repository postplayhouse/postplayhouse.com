import { cleanup, render } from "@testing-library/svelte"
import { afterEach, describe, expect, test } from "vitest"
import Markdown, { renderMarkdown } from "./Markdown.svelte"

afterEach(cleanup)

describe("member biography Markdown", () => {
	test("keeps Markdown formatting but escapes hostile raw HTML", () => {
		const html = renderMarkdown(
			'Hello **world** <img src=x onerror="alert(1)"><script>alert(2)</script> [bad](javascript:alert(3))',
			false,
		)

		expect(html).toContain("<strong>world</strong>")
		expect(html).not.toContain("<img")
		expect(html).not.toContain("<script")
		expect(html).toContain("&lt;img")
		expect(html).toContain("&lt;script&gt;")
		expect(html).not.toContain("javascript:")
	})

	test.each([
		"javascript:alert(1)",
		"JaVaScRiPt:alert(1)",
		"javascript&colon;alert(1)",
		"java&Tab;script:alert(1)",
		"java&NewLine;script:alert(1)",
		"&#106;avascript:alert(1)",
		"java&#x09;script:alert(1)",
		"java%0Ascript:alert(1)",
		"%256a%2561vascript:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"//evil.example/x",
		"\\\\evil.example/x",
		"/\\evil.example/x",
	])("does not render an active link for %s", (url) => {
		const view = render(Markdown, {
			source: `[hostile](${url})`,
			allowHtml: false,
		})
		const anchors = [...view.container.querySelectorAll("a")]
		expect(anchors.map((anchor) => anchor.protocol)).not.toContain(
			expect.stringMatching(/^(?:javascript|data):$/i),
		)
		expect(anchors).toHaveLength(0)
	})

	test.each([
		"https://example.com",
		"http://example.com",
		"mailto:x@example.com",
		"tel:+1234",
		"/about",
		"bio",
		"bio?next=https%3A%2F%2Fexample.com&mode=full",
		"#top",
	])("preserves supported safe link %s", (url) => {
		const view = render(Markdown, {
			source: `[safe](${url})`,
			allowHtml: false,
		})
		expect(view.getByRole("link", { name: "safe" })).toBeInTheDocument()
	})
})
