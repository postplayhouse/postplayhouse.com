import { beforeEach, describe, expect, it, vi } from "vitest"
import { Blob as NodeBlob } from "node:buffer"

const mocks = vi.hoisted(() => ({
	auth: vi.fn(),
	save: vi.fn(),
	upload: vi.fn(),
	delete: vi.fn(),
	isReferenced: vi.fn(),
	getCleanupKeys: vi.fn(),
	completeCleanup: vi.fn(),
	validate: vi.fn(),
	historical: vi.fn(),
}))
vi.mock("../passphraseHelpers", () => ({
	individualPassphraseDetails: mocks.auth,
}))
vi.mock("$lib/server/blobs", async (original) => ({
	...(await original<typeof import("$lib/server/blobs")>()),
	savePendingBio: mocks.save,
	isOriginalImageReferenced: mocks.isReferenced,
	getOriginalCleanupKeys: mocks.getCleanupKeys,
	completeOriginalCleanup: mocks.completeCleanup,
}))
vi.mock("$lib/server/b2", () => ({
	uploadBufferToB2: mocks.upload,
	deleteFileFromB2: mocks.delete,
}))
vi.mock("$lib/server/imageProcessing", () => ({
	validateHeadshotUpload: mocks.validate,
}))
vi.mock("$lib/server/bio-headshots", () => ({
	approvedHistoricalHeadshot: mocks.historical,
}))

import { POST } from "./+server"

const required = ["firstName", "lastName", "location", "email", "bio"]
const blob = (contents: string) => new NodeBlob([contents]) as unknown as Blob
function base(upload = false) {
	const form = new FormData()
	for (const field of required)
		form.set(field, field === "email" ? "a@b.test" : field)
	form.set("useOldHeadshot", upload ? "false" : "true")
	if (upload)
		form.set(
			"imageFile",
			new NodeBlob(["image"], { type: "image/jpeg" }) as unknown as Blob,
			"same.jpg",
		)
	else form.set("oldImageSrcPath", "src/images/people/2024/allowed.jpg")
	return form
}
function request(form: FormData) {
	return { formData: async () => form } as unknown as Request
}
async function post(form: FormData) {
	return POST({ request: request(form) } as Parameters<typeof POST>[0])
}
function noExternal() {
	expect(mocks.upload).not.toHaveBeenCalled()
	expect(mocks.save).not.toHaveBeenCalled()
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.auth.mockReturnValue({ correct: true, position: 12 })
	mocks.historical.mockImplementation((id: string) =>
		id === "2024/allowed.jpg" ? { id, picture: {} } : undefined,
	)
	mocks.validate.mockResolvedValue({
		buffer: Buffer.from("validated"),
		extension: "jpg",
		contentType: "image/jpeg",
	})
	mocks.upload.mockImplementation((_b, key) => Promise.resolve(key))
	mocks.save.mockResolvedValue([])
	mocks.delete.mockResolvedValue(undefined)
	mocks.isReferenced.mockResolvedValue(false)
	mocks.getCleanupKeys.mockResolvedValue([])
	mocks.completeCleanup.mockResolvedValue(true)
})

describe("POST /api/bio-submission/submit", () => {
	it.each(["staffPositions", "productionPositions", "roles"])(
		"rejects malformed %s JSON",
		async (field) => {
			const form = base()
			form.set(field, "{")
			expect((await post(form)).status).toBe(400)
			noExternal()
		},
	)
	it.each([
		["staffPositions", "{}"],
		["productionPositions", "[]"],
		["roles", '{"show":"role"}'],
	])("rejects wrong-shaped %s", async (field, value) => {
		const form = base()
		form.set(field, value)
		expect((await post(form)).status).toBe(400)
		noExternal()
	})

	it.each(required)("rejects missing required scalar %s", async (field) => {
		const form = base()
		form.delete(field)
		expect((await post(form)).status).toBe(400)
		noExternal()
	})
	it.each(required)("rejects duplicate required scalar %s", async (field) => {
		const form = base()
		form.append(field, "duplicate")
		expect((await post(form)).status).toBe(400)
		noExternal()
	})
	it.each(required)("rejects whitespace required scalar %s", async (field) => {
		const form = base()
		form.set(field, "  ")
		expect((await post(form)).status).toBe(400)
		noExternal()
	})
	it.each(required)("rejects File-valued required scalar %s", async (field) => {
		const form = base()
		form.set(field, blob("x"), "x.txt")
		expect((await post(form)).status).toBe(400)
		noExternal()
	})

	it.each([
		["unknown field", (f: FormData) => f.set("groups", "[]")],
		["admin field", (f: FormData) => f.set("approvedBy", "attacker")],
		["invalid boolean", (f: FormData) => f.set("useOldHeadshot", "yes")],
		[
			"duplicate image",
			(f: FormData) => {
				f.delete("oldImageSrcPath")
				f.set("useOldHeadshot", "false")
				f.append("imageFile", blob("a"), "a.jpg")
				f.append("imageFile", blob("b"), "b.jpg")
			},
		],
		[
			"neither image",
			(f: FormData) => {
				f.delete("oldImageSrcPath")
				f.set("useOldHeadshot", "false")
			},
		],
		["both choices", (f: FormData) => f.set("imageFile", blob("a"), "a.jpg")],
		[
			"old path in upload mode",
			(f: FormData) => f.set("useOldHeadshot", "false"),
		],
	])("rejects %s", async (_name, mutate) => {
		const form = base()
		mutate(form)
		expect((await post(form)).status).toBe(400)
		noExternal()
	})

	it.each([
		"../x.jpg",
		"static/images/people/2024/allowed.jpg",
		"src/images/people/%2e%2e/x.jpg",
		"https://evil/x.jpg",
		"src/images/people/2024/unknown.jpg",
		"src/images/people/2024/allowed.png",
		"src/images/people/99999/allowed.jpg",
	])("rejects historical path %s", async (path) => {
		const form = base()
		form.set("oldImageSrcPath", path)
		expect((await post(form)).status).toBe(400)
		noExternal()
	})

	it("saves an authoritative historical path and derived year", async () => {
		expect((await post(base())).status).toBe(200)
		expect(mocks.upload).not.toHaveBeenCalled()
		expect(mocks.save).toHaveBeenCalledWith(
			expect.any(Number),
			expect.objectContaining({
				originalImageUrl: "src/images/people/2024/allowed.jpg",
				imageYear: 2024,
			}),
		)
	})

	it("propagates image validation rejection without storage access", async () => {
		mocks.validate.mockRejectedValue(new Error("bad image"))
		expect((await post(base(true))).status).toBe(400)
		noExternal()
	})

	it("validates structured data before the image validator", async () => {
		const form = base(true)
		form.set("staffPositions", "{}")
		expect((await post(form)).status).toBe(400)
		expect(mocks.validate).not.toHaveBeenCalled()
		noExternal()
	})

	it("uploads canonical validated bytes to a safe unique key and saves that exact key", async () => {
		const form = base(true)
		form.set("staffPositions", '["Director"]')
		form.set("productionPositions", '{"Show":["Designer"]}')
		form.set("roles", '{"Show":["Role"]}')
		expect((await post(form)).status).toBe(200)
		const [, key, type] = mocks.upload.mock.calls[0]
		expect(mocks.upload.mock.calls[0][0]).toEqual(Buffer.from("validated"))
		expect(type).toBe("image/jpeg")
		expect(key).toMatch(/^originals\/\d{4}\/[-0-9a-f]{36}\.jpg$/)
		expect(mocks.save.mock.calls[0][1].originalImageUrl).toBe(key)
	})

	it("gives repeated same-name uploads distinct keys", async () => {
		await post(base(true))
		const first = mocks.upload.mock.calls[0][1]
		await post(base(true))
		expect(mocks.upload.mock.calls[1][1]).not.toBe(first)
	})

	it.each(["throw", "mismatch"])(
		"returns 500 for B2 %s and does not save",
		async (kind) => {
			if (kind === "throw")
				mocks.upload.mockRejectedValue(new Error("secret B2 error"))
			else mocks.upload.mockResolvedValue("attacker/key.jpg")
			const response = await post(base(true))
			expect(response.status).toBe(500)
			expect(await response.text()).not.toContain("secret B2 error")
			expect(mocks.save).not.toHaveBeenCalled()
		},
	)

	it("deletes the uploaded image when Blob save fails", async () => {
		mocks.save.mockRejectedValue(new Error("secret Blob error"))
		const response = await post(base(true))
		expect(response.status).toBe(500)
		expect(mocks.upload).toHaveBeenCalledTimes(1)
		expect(mocks.delete).toHaveBeenCalledWith(mocks.upload.mock.calls[0][1])
		expect(await response.text()).not.toContain("secret Blob error")
	})

	it("does not delete an uploaded image when a lost save response actually persisted it", async () => {
		mocks.save.mockRejectedValue(new Error("response lost"))
		mocks.isReferenced.mockResolvedValue(true)
		mocks.getCleanupKeys.mockResolvedValue([])

		expect((await post(base(true))).status).toBe(200)
		expect(mocks.delete).not.toHaveBeenCalled()
	})

	it("deletes and finalizes superseded original cleanup receipts", async () => {
		mocks.save.mockResolvedValue([
			"originals/2027/old-a.jpg",
			"originals/2027/old-b.png",
		])

		expect((await post(base(true))).status).toBe(200)
		expect(mocks.delete.mock.calls).toEqual([
			["originals/2027/old-a.jpg"],
			["originals/2027/old-b.png"],
		])
		expect(mocks.completeCleanup.mock.calls).toEqual([
			[expect.any(Number), 12, "originals/2027/old-a.jpg"],
			[expect.any(Number), 12, "originals/2027/old-b.png"],
		])
	})

	it("leaves a superseded cleanup receipt retryable when deletion fails", async () => {
		mocks.save.mockResolvedValue(["originals/2027/old.jpg"])
		mocks.delete.mockRejectedValue(new Error("B2 unavailable"))

		const response = await post(base(true))
		expect(response.status).toBe(500)
		expect(await response.text()).toContain("bio was saved")
		expect(mocks.completeCleanup).not.toHaveBeenCalled()
	})

	it("authenticates before form parsing and gives malformed unauthenticated requests no access", async () => {
		mocks.auth.mockReturnValue({ correct: false })
		const malformed = {
			formData: vi.fn(() => {
				throw new Error("must not parse")
			}),
		} as unknown as Request
		const response = await POST({ request: malformed } as Parameters<
			typeof POST
		>[0])
		expect(response.status).toBe(403)
		expect(malformed.formData).not.toHaveBeenCalled()
		noExternal()
	})

	it("orders validator, B2, then Blob save", async () => {
		const order: string[] = []
		mocks.validate.mockImplementation(async () => {
			order.push("validate")
			return {
				buffer: Buffer.from("x"),
				extension: "jpg",
				contentType: "image/jpeg",
			}
		})
		mocks.upload.mockImplementation(async (_b, key) => {
			order.push("upload")
			return key
		})
		mocks.save.mockImplementation(async () => {
			order.push("save")
			return []
		})
		expect((await post(base(true))).status).toBe(200)
		expect(order).toEqual(["validate", "upload", "save"])
	})
})
