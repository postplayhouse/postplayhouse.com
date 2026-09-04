import { beforeEach, describe, expect, it, vi } from "vitest"

const privateEnv = vi.hoisted(() => ({
	INDIVIDUAL_PASSPHRASES_LIST: "member-passphrase,admin-passphrase",
	ADMIN_PASSPHRASE_POSITIONS: "2",
	CONTEXT: "deploy-preview",
	PLAYWRIGHT_TEST: "true",
	NETLIFY_API_TOKEN: "test-netlify-token",
	NETLIFY_SITE_ID: "test-site-id",
}))

vi.mock("$env/dynamic/private", () => ({ env: privateEnv }))

import { POST } from "./+server"

function createEvent(authorization?: string) {
	const headers = new Headers()
	if (authorization) headers.set("Authorization", authorization)

	return {
		request: new Request("https://example.com/api/admin/bios/purge-cache", {
			method: "POST",
			headers,
		}),
		url: new URL("https://example.com/api/admin/bios/purge-cache"),
	}
}

describe("POST /api/admin/bios/purge-cache", () => {
	beforeEach(() => {
		privateEnv.CONTEXT = "deploy-preview"
		privateEnv.PLAYWRIGHT_TEST = "true"
		vi.restoreAllMocks()
	})

	it.each([
		["missing authorization", undefined],
		["invalid authorization", "not-valid"],
		["non-admin authorization", "member-passphrase"],
	])("returns 403 for %s", async (_case, authorization) => {
		await expect(
			POST(createEvent(authorization) as never),
		).rejects.toMatchObject({
			status: 403,
		})
	})

	it("simulates the purge and each warm request without fetching", async () => {
		const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {})
		const fetchSpy = vi.spyOn(globalThis, "fetch")
		privateEnv.CONTEXT = "production"
		const requestEvent = createEvent("admin-passphrase")

		const response = await POST(requestEvent as never)

		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({
			success: true,
			simulated: true,
			purge: { tag: "bios", success: true, status: "simulated" },
			warming: [
				{
					url: "/api/people/2027.json",
					success: true,
					status: "simulated",
				},
				{ url: "/who/2027/", success: true, status: "simulated" },
				{ url: "/program-bios/", success: true, status: "simulated" },
			],
		})
		expect(fetchSpy).not.toHaveBeenCalled()
		expect(consoleInfo).toHaveBeenCalledOnce()
	})

	it("purges the bios tag before warming each URL in production", async () => {
		privateEnv.CONTEXT = "production"
		privateEnv.PLAYWRIGHT_TEST = "false"
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(new Response(null, { status: 202 }))
			.mockResolvedValueOnce(
				new Response(null, {
					status: 200,
					headers: {
						"Content-Type": "application/json",
						"X-People-API-Health": "approved-storage-v1",
					},
				}),
			)
			.mockResolvedValue(new Response(null, { status: 200 }))

		const response = await POST(createEvent("admin-passphrase") as never)

		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({
			success: true,
			simulated: false,
			purge: { tag: "bios", success: true, status: 202 },
			warming: [
				{ url: "/api/people/2027.json", success: true, status: 200 },
				{ url: "/who/2027/", success: true, status: 200 },
				{ url: "/program-bios/", success: true, status: 200 },
			],
		})
		expect(fetchSpy).toHaveBeenNthCalledWith(
			1,
			"https://api.netlify.com/api/v1/purge",
			expect.objectContaining({
				method: "POST",
				body: JSON.stringify({
					site_id: "test-site-id",
					cache_tags: ["bios"],
				}),
			}),
		)
		expect(
			fetchSpy.mock.calls.slice(1).map(([input]) => String(input)),
		).toEqual([
			"https://example.com/api/people/2027.json",
			"https://example.com/who/2027/",
			"https://example.com/program-bios/",
		])
	})

	it("skips pages when the people API 200 lacks its health contract", async () => {
		privateEnv.CONTEXT = "production"
		privateEnv.PLAYWRIGHT_TEST = "false"
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(new Response(null, { status: 202 }))
			.mockResolvedValueOnce(
				new Response("<html>wrong endpoint</html>", {
					status: 200,
					headers: { "Content-Type": "text/html" },
				}),
			)

		const response = await POST(createEvent("admin-passphrase") as never)
		const body = await response.json()
		expect(response.status).toBe(503)
		expect(body.success).toBe(false)
		expect(
			body.warming
				.slice(1)
				.every((result: { status: string }) => result.status === "skipped"),
		).toBe(true)
		expect(fetchSpy).toHaveBeenCalledTimes(2)
	})

	it("returns 503 with null API status and skips pages when API warming throws", async () => {
		privateEnv.CONTEXT = "production"
		privateEnv.PLAYWRIGHT_TEST = "false"
		vi.spyOn(console, "error").mockImplementation(() => undefined)
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(new Response(null, { status: 202 }))
			.mockRejectedValueOnce(new Error("network down"))
		const response = await POST(createEvent("admin-passphrase") as never)
		expect(response.status).toBe(503)
		expect((await response.json()).warming).toEqual([
			{ url: "/api/people/2027.json", success: false, status: null },
			{ url: "/who/2027/", success: false, status: "skipped" },
			{ url: "/program-bios/", success: false, status: "skipped" },
		])
		expect(fetchSpy).toHaveBeenCalledTimes(2)
	})

	it.each([
		["non-2xx", new Response(null, { status: 500 }), 500],
		[
			"missing health header",
			new Response("{}", {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
			200,
		],
		[
			"wrong health header",
			new Response("{}", {
				status: 200,
				headers: {
					"Content-Type": "application/json",
					"X-People-API-Health": "wrong",
				},
			}),
			200,
		],
		[
			"wrong content type",
			new Response("{}", {
				status: 200,
				headers: {
					"Content-Type": "text/plain",
					"X-People-API-Health": "approved-storage-v1",
				},
			}),
			200,
		],
	] as const)(
		"returns 503 and skips pages for canonical API %s",
		async (_case, api, status) => {
			privateEnv.CONTEXT = "production"
			privateEnv.PLAYWRIGHT_TEST = "false"
			const fetchSpy = vi
				.spyOn(globalThis, "fetch")
				.mockResolvedValueOnce(new Response(null, { status: 202 }))
				.mockResolvedValueOnce(api)
			const response = await POST(createEvent("admin-passphrase") as never)
			const body = await response.json()
			expect(response.status).toBe(503)
			expect(body.warming[0]).toEqual({
				url: "/api/people/2027.json",
				success: false,
				status,
			})
			expect(
				body.warming.slice(1).map(({ status }: { status: string }) => status),
			).toEqual(["skipped", "skipped"])
			expect(fetchSpy).toHaveBeenCalledTimes(2)
		},
	)

	it.each(["non-2xx", "throw"])(
		"returns exact page results when one page warm has a %s",
		async (failure) => {
			privateEnv.CONTEXT = "production"
			privateEnv.PLAYWRIGHT_TEST = "false"
			vi.spyOn(console, "error").mockImplementation(() => undefined)
			const fetchSpy = vi
				.spyOn(globalThis, "fetch")
				.mockResolvedValueOnce(new Response(null, { status: 202 }))
				.mockResolvedValueOnce(
					new Response("{}", {
						status: 200,
						headers: {
							"Content-Type": "application/json",
							"X-People-API-Health": "approved-storage-v1",
						},
					}),
				)
			if (failure === "throw")
				fetchSpy.mockRejectedValueOnce(new Error("page down"))
			else fetchSpy.mockResolvedValueOnce(new Response(null, { status: 500 }))
			fetchSpy.mockResolvedValueOnce(new Response(null, { status: 204 }))
			const response = await POST(createEvent("admin-passphrase") as never)
			expect(response.status).toBe(502)
			expect((await response.json()).warming).toEqual([
				{ url: "/api/people/2027.json", success: true, status: 200 },
				{
					url: "/who/2027/",
					success: false,
					status: failure === "throw" ? null : 500,
				},
				{ url: "/program-bios/", success: true, status: 204 },
			])
			expect(fetchSpy).toHaveBeenCalledTimes(4)
		},
	)
})
