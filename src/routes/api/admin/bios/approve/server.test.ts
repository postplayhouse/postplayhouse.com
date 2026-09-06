import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
	individualPassphraseDetails: vi.fn(),
	isAdmin: vi.fn(),
	getPendingBio: vi.fn(),
	getApprovalForRevision: vi.fn(),
	approveBio: vi.fn(),
	checkedInGroups: vi.fn(),
	downloadFromB2: vi.fn(),
	uploadBufferToB2: vi.fn(),
	deleteFileFromB2: vi.fn(),
	processHeadshotImage: vi.fn(),
	getOptimizedImagePath: vi.fn(),
}))

vi.mock("../../../bio-submission/passphraseHelpers.js", () => ({
	individualPassphraseDetails: mocks.individualPassphraseDetails,
	isAdmin: mocks.isAdmin,
}))
vi.mock("$lib/server/blobs", () => ({
	getPendingBio: mocks.getPendingBio,
	getApprovalForRevision: mocks.getApprovalForRevision,
	approveBio: mocks.approveBio,
}))
vi.mock("$lib/server/bioMetadata", () => ({
	checkedInGroups: mocks.checkedInGroups,
}))
vi.mock("$lib/server/b2", () => ({
	downloadFromB2: mocks.downloadFromB2,
	uploadBufferToB2: mocks.uploadBufferToB2,
	deleteFileFromB2: mocks.deleteFileFromB2,
}))
vi.mock("$lib/server/imageProcessing", () => ({
	processHeadshotImage: mocks.processHeadshotImage,
	getOptimizedImagePath: mocks.getOptimizedImagePath,
}))

import { season } from "$data/seasons"
import { POST } from "./+server"

const pending = {
	position: 12,
	revision: "etag-1",
	firstName: "Original",
	lastName: "Name",
	location: "Old place",
	email: "old@example.com",
	bio: "Old bio",
	originalImageUrl: "originals/2027/original.jpg",
	imageYear: 2027,
	submittedAt: "2026-09-04T00:00:00.000Z",
}

const reviewed = {
	firstName: "Reviewed",
	lastName: "Person",
	location: "New place",
	email: "new@example.com",
	bio: "New bio",
	programBio: "Program bio",
	staffPositions: ["Director"],
	productionPositions: { Hamlet: ["Designer"] },
	roles: { Hamlet: ["Player"] },
}

function request(body: unknown, authorization = "admin") {
	return new Request("http://example.com/api/admin/bios/approve", {
		method: "POST",
		headers: {
			Authorization: authorization,
			"content-type": "application/json",
		},
		body: typeof body === "string" ? body : JSON.stringify(body),
	})
}

async function post(metadata: unknown = {}) {
	return POST({
		request: request({ position: 12, revision: "etag-1", reviewed, metadata }),
		fetch: vi.fn<typeof fetch>(),
	} as unknown as Parameters<typeof POST>[0])
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.individualPassphraseDetails.mockReturnValue({
		correct: true,
		position: 3,
	})
	mocks.isAdmin.mockReturnValue(true)
	mocks.getPendingBio.mockResolvedValue(pending)
	mocks.getApprovalForRevision.mockResolvedValue(null)
	mocks.checkedInGroups.mockReturnValue(["staff"])
	mocks.downloadFromB2.mockResolvedValue(Buffer.from("original"))
	mocks.processHeadshotImage.mockResolvedValue(Buffer.from("optimized"))
	mocks.getOptimizedImagePath.mockReturnValue("optimized/2027/original.jpg")
	mocks.uploadBufferToB2.mockImplementation((_buffer, key) =>
		Promise.resolve(key),
	)
	mocks.deleteFileFromB2.mockResolvedValue(undefined)
	mocks.approveBio.mockResolvedValue({
		status: "applied",
		bio: { ...pending, ...reviewed },
	})
})

describe("POST /api/admin/bios/approve", () => {
	it("requires admin authentication before validating the body", async () => {
		mocks.individualPassphraseDetails.mockReturnValue({ correct: false })
		await expect(post()).rejects.toMatchObject({ status: 403 })
		expect(mocks.getPendingBio).not.toHaveBeenCalled()

		mocks.individualPassphraseDetails.mockReturnValue({
			correct: true,
			position: 8,
		})
		mocks.isAdmin.mockReturnValue(false)
		await expect(post()).rejects.toMatchObject({ status: 403 })
	})

	it.each([
		["malformed JSON", "{"],
		[
			"unknown immutable field",
			{
				position: 12,
				reviewed: { ...reviewed, imageYear: 2026 },
				metadata: {},
			},
		],
		[
			"unknown group",
			{ position: 12, reviewed, metadata: { groups: ["other"] } },
		],
		[
			"duplicate group",
			{ position: 12, reviewed, metadata: { groups: ["cast", "cast"] } },
		],
	])("rejects %s", async (_label, body) => {
		await expect(
			POST({ request: request(body) } as Parameters<typeof POST>[0]),
		).rejects.toMatchObject({ status: 400 })
		expect(mocks.getPendingBio).not.toHaveBeenCalled()
	})

	it.each([
		["omitted groups preserve YAML", {}, ["staff"]],
		["an empty list clears groups", { groups: [] }, []],
		[
			"a nonempty list replaces groups",
			{ groups: ["cast", "crew"] },
			["cast", "crew"],
		],
	])("%s", async (_label, metadata, expectedGroups) => {
		const response = await post(metadata)
		expect(response.status).toBe(200)
		const uniquePath = "optimized/2027/original-8323ea433ff6e0e4cfd0.jpg"
		expect(mocks.approveBio).toHaveBeenCalledWith(
			season,
			pending,
			"admin-position-3",
			uniquePath,
			reviewed,
			expectedGroups,
		)
		expect(mocks.getOptimizedImagePath).toHaveBeenCalledWith(
			season,
			pending.firstName,
			pending.lastName,
		)
	})

	it("rejects a stale body before image work", async () => {
		await expect(
			POST({
				request: request({
					position: 12,
					revision: "stale",
					reviewed,
					metadata: {},
				}),
			} as Parameters<typeof POST>[0]),
		).rejects.toMatchObject({ status: 409 })
		expect(mocks.downloadFromB2).not.toHaveBeenCalled()
		expect(mocks.processHeadshotImage).not.toHaveBeenCalled()
		expect(mocks.uploadBufferToB2).not.toHaveBeenCalled()
	})

	it("fetches a validated historical headshot from published assets", async () => {
		mocks.getPendingBio.mockResolvedValue({
			...pending,
			originalImageUrl: "src/images/people/2026/jo-arnold.jpg",
		})
		const assetFetch = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(Buffer.from("historical"), { status: 200 }),
		)
		const response = await POST({
			request: request({
				position: 12,
				revision: "etag-1",
				reviewed,
				metadata: {},
			}),
			fetch: assetFetch,
		} as unknown as Parameters<typeof POST>[0])

		expect(response.status).toBe(200)
		expect(assetFetch).toHaveBeenCalledWith(
			"/images/people/2026/jo-arnold.jpg",
		)
		expect(mocks.processHeadshotImage).toHaveBeenCalledWith(
			Buffer.from("historical"),
		)
		expect(mocks.downloadFromB2).not.toHaveBeenCalled()
	})

	it.each([
		"src/images/people/2026/../../secret.jpg",
		"src/images/sponsors/logo.png",
	])("rejects malformed historical path %s before fetch", async (originalImageUrl) => {
		mocks.getPendingBio.mockResolvedValue({ ...pending, originalImageUrl })
		const assetFetch = vi.fn<typeof fetch>()
		const result = POST({
			request: request({
				position: 12,
				revision: "etag-1",
				reviewed,
				metadata: {},
			}),
			fetch: assetFetch,
		} as unknown as Parameters<typeof POST>[0])

		await expect(result).rejects.toMatchObject({
			status: 500,
			body: {
				message: "Failed to approve bio: Invalid historical headshot path",
			},
		})
		expect(assetFetch).not.toHaveBeenCalled()
		expect(mocks.processHeadshotImage).not.toHaveBeenCalled()
	})

	it("does not process a missing published historical asset", async () => {
		mocks.getPendingBio.mockResolvedValue({
			...pending,
			originalImageUrl: "src/images/people/2026/jo-arnold.jpg",
		})
		const result = POST({
			request: request({
				position: 12,
				revision: "etag-1",
				reviewed,
				metadata: {},
			}),
			fetch: vi
				.fn<typeof fetch>()
				.mockResolvedValue(new Response("missing", { status: 404 })),
		} as unknown as Parameters<typeof POST>[0])

		await expect(result).rejects.toMatchObject({
			status: 500,
			body: {
				message:
					"Failed to approve bio: Published historical headshot returned 404",
			},
		})
		expect(mocks.processHeadshotImage).not.toHaveBeenCalled()
	})

	it("uses the once-fetched revision and reports a replacement during processing", async () => {
		mocks.approveBio.mockResolvedValue(null)
		const response = await post()
		expect(response.status).toBe(409)
		expect(mocks.getPendingBio).toHaveBeenCalledOnce()
		expect(mocks.uploadBufferToB2).toHaveBeenCalledWith(
			Buffer.from("optimized"),
			"optimized/2027/original-8323ea433ff6e0e4cfd0.jpg",
			"image/jpeg",
		)
		expect(mocks.approveBio).toHaveBeenCalledWith(
			season,
			pending,
			"admin-position-3",
			"optimized/2027/original-8323ea433ff6e0e4cfd0.jpg",
			reviewed,
			["staff"],
		)
		expect(mocks.deleteFileFromB2).toHaveBeenCalledWith(
			"optimized/2027/original-8323ea433ff6e0e4cfd0.jpg",
		)
	})

	it("deletes the optimized image when the approval CAS throws without applying", async () => {
		mocks.approveBio.mockRejectedValue(new Error("Blob unavailable"))

		await expect(post()).rejects.toMatchObject({ status: 500 })
		expect(mocks.getApprovalForRevision).toHaveBeenCalledWith(
			season,
			12,
			"etag-1",
		)
		expect(mocks.deleteFileFromB2).toHaveBeenCalledWith(
			"optimized/2027/original-8323ea433ff6e0e4cfd0.jpg",
		)
	})

	it("keeps an optimized image referenced by an approval whose response was lost", async () => {
		mocks.approveBio.mockRejectedValue(new Error("response lost"))
		mocks.getApprovalForRevision.mockResolvedValue({
			...pending,
			...reviewed,
			optimizedImageUrl:
				"optimized/2027/original-8323ea433ff6e0e4cfd0.jpg",
		})

		expect((await post()).status).toBe(200)
		expect(mocks.deleteFileFromB2).not.toHaveBeenCalled()
	})

	it("returns an already-applied approval without reprocessing", async () => {
		mocks.getPendingBio.mockResolvedValue(null)
		mocks.getApprovalForRevision.mockResolvedValue({
			...pending,
			optimizedImageUrl: "optimized/immutable.jpg",
		})
		const response = await post()
		expect(response.status).toBe(200)
		expect(mocks.downloadFromB2).not.toHaveBeenCalled()
		expect(mocks.uploadBufferToB2).not.toHaveBeenCalled()
	})
})
