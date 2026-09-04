import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
	listApprovedBios: vi.fn(),
	downloadFromB2: vi.fn(),
}))
vi.mock("$lib/server/blobs", () => ({
	listApprovedBios: mocks.listApprovedBios,
}))
vi.mock("$lib/server/b2", () => ({ downloadFromB2: mocks.downloadFromB2 }))

import { GET } from "./+server"

describe("approved headshot proxy", () => {
	beforeEach(() => vi.clearAllMocks())

	it("serves only an approved optimized image", async () => {
		mocks.listApprovedBios.mockResolvedValue([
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
	})

	it.each(["unapproved.jpg", "../secret.jpg"])(
		"rejects %s",
		async (filename) => {
			mocks.listApprovedBios.mockResolvedValue([])
			await expect(
				GET({ params: { year: "2027", filename } } as Parameters<
					typeof GET
				>[0]),
			).rejects.toMatchObject({ status: 404 })
			expect(mocks.downloadFromB2).not.toHaveBeenCalled()
		},
	)
})
