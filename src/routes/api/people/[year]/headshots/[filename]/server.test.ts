import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
	getApprovedBiosAtPositions: vi.fn(),
	downloadFromB2: vi.fn(),
}))
vi.mock("$lib/server/blobs", () => ({
	getApprovedBiosAtPositions: mocks.getApprovedBiosAtPositions,
}))
vi.mock("$lib/server/b2", () => ({ downloadFromB2: mocks.downloadFromB2 }))

import { GET } from "./+server"

describe("approved headshot proxy", () => {
	beforeEach(() => vi.clearAllMocks())

	it("serves only an approved optimized image", async () => {
		mocks.getApprovedBiosAtPositions.mockResolvedValue([
			{ optimizedImageUrl: "optimized/2027/ada.jpg" },
		])
		mocks.downloadFromB2.mockResolvedValue(Buffer.from([0xff, 0xd8]))
		const response = await GET({
			params: { year: "2027", filename: "ada.jpg" },
		} as Parameters<typeof GET>[0])
		expect(response.headers.get("Content-Type")).toBe("image/jpeg")
		expect(response.headers.get("Cache-Control")).toBe("private, no-store")
		expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff")
		expect(mocks.downloadFromB2).toHaveBeenCalledWith("optimized/2027/ada.jpg")
		const positions = mocks.getApprovedBiosAtPositions.mock.calls[0][1]
		expect(positions.length).toBeGreaterThan(1)
		expect(new Set(positions).size).toBe(positions.length)
	})

	it.each(["unapproved.jpg", "../secret.jpg"])(
		"rejects %s",
		async (filename) => {
			mocks.getApprovedBiosAtPositions.mockResolvedValue([])
			await expect(
				GET({ params: { year: "2027", filename } } as Parameters<
					typeof GET
				>[0]),
			).rejects.toMatchObject({ status: 404 })
			expect(mocks.downloadFromB2).not.toHaveBeenCalled()
		},
	)

	it("returns 503 when approval storage fails", async () => {
		mocks.getApprovedBiosAtPositions.mockRejectedValue(new Error("unavailable"))
		const response = await GET({
			params: { year: "2027", filename: "ada.jpg" },
		} as Parameters<typeof GET>[0])
		expect(response.status).toBe(503)
		expect(response.headers.get("cache-control")).toBe("private, no-store")
		expect(response.headers.get("netlify-cdn-cache-control")).toBe("no-store")
		expect(mocks.downloadFromB2).not.toHaveBeenCalled()
	})
})
