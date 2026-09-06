import { describe, expect, it } from "vitest"

import { GET } from "./+server"

describe("GET /api/bio-submission/upload-url", () => {
	it.each(["", "?count=1", "?count=1000000000", "?count=Infinity"])(
		"is retired without returning credential material for %s",
		async () => {
			const response = GET()
			const body = await response.text()

			expect(response.status).toBe(410)
			expect(body).toContain("Endpoint Retired")
			expect(body).not.toMatch(/authorizationToken|uploadUrl/i)
		},
	)

	it("directs clients to the validated submission flow", async () => {
		const response = GET()

		expect(await response.json()).toMatchObject({
			message: "Submit headshots through the bio submission form.",
		})
	})
})
