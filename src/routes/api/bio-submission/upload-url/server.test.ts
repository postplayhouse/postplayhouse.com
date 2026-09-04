import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
	auth: vi.fn(),
	getB2UploadCreds: vi.fn(),
}))

vi.mock("../passphraseHelpers", () => ({
	individualPassphraseDetails: mocks.auth,
}))
vi.mock("$lib/server/b2", () => ({
	getB2UploadCreds: mocks.getB2UploadCreds,
}))

import { GET } from "./+server"

function request(count?: number) {
	const url = new URL("https://example.com/api/bio-submission/upload-url")
	if (count !== undefined) url.searchParams.set("count", String(count))
	return GET({ request: new Request(url), url } as Parameters<typeof GET>[0])
}

describe("GET /api/bio-submission/upload-url", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.auth.mockReturnValue({ correct: true, position: 1 })
		mocks.getB2UploadCreds.mockResolvedValue({
			uploadUrl: "https://upload.example",
			authorizationToken: "upload-token",
		})
	})

	it("rejects unauthorized requests before requesting B2 credentials", async () => {
		mocks.auth.mockReturnValue({ correct: false })

		const response = await request(3)

		expect(response.status).toBe(403)
		expect(mocks.getB2UploadCreds).not.toHaveBeenCalled()
	})

	it("returns the requested number of upload credential objects in an array", async () => {
		mocks.getB2UploadCreds
			.mockResolvedValueOnce({
				uploadUrl: "https://upload.example/1",
				authorizationToken: "token-1",
			})
			.mockResolvedValueOnce({
				uploadUrl: "https://upload.example/2",
				authorizationToken: "token-2",
			})

		const response = await request(2)

		expect(response.status).toBe(200)
		expect(await response.json()).toEqual([
			{ uploadUrl: "https://upload.example/1", authorizationToken: "token-1" },
			{ uploadUrl: "https://upload.example/2", authorizationToken: "token-2" },
		])
		expect(mocks.getB2UploadCreds).toHaveBeenCalledTimes(2)
	})

	it("delegates the default credential request to the shared B2 helper", async () => {
		const response = await request()

		expect(response.status).toBe(200)
		expect(mocks.getB2UploadCreds).toHaveBeenCalledOnce()
	})
})
