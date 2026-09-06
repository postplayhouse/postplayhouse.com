import { beforeEach, describe, expect, it, vi } from "vitest"

const env = vi.hoisted(() => ({
	CONTEXT: "deploy-preview" as string | undefined,
	PLAYWRIGHT_TEST: "false",
}))
const mock = vi.hoisted(() => {
	let version = 0
	function createStore(values: Map<string, { data: unknown; etag: string }>) {
		return {
			getWithMetadata: vi.fn(async (key: string) => values.get(key) ?? null),
			get: vi.fn(async (_key: string): Promise<unknown> => null),
			list: vi.fn(async (_options?: { prefix?: string }) => ({
				blobs: [] as { key: string }[],
			})),
			setJSON: vi.fn(
				async (
					key: string,
					data: unknown,
					options?: { onlyIfNew?: boolean; onlyIfMatch?: string },
				) => {
					const old = values.get(key)
					if (
						(options?.onlyIfNew && old) ||
						(options?.onlyIfMatch && old?.etag !== options.onlyIfMatch)
					)
						return { modified: false, etag: old?.etag ?? "" }
					const etag = `v${++version}`
					values.set(key, { data, etag })
					return { modified: true, etag }
				},
			),
		}
	}
	const values = new Map<string, { data: unknown; etag: string }>()
	const persistentValues = new Map<string, { data: unknown; etag: string }>()
	const store = createStore(values)
	const persistentStore = createStore(persistentValues)
	return {
		values,
		persistentValues,
		store,
		persistentStore,
		getStore: vi.fn(() => persistentStore),
		getDeployStore: vi.fn(() => store),
	}
})

vi.mock("$env/dynamic/private", () => ({ env }))
vi.mock("@netlify/blobs", () => ({
	getStore: mock.getStore,
	getDeployStore: mock.getDeployStore,
}))

import {
	approveBio,
	completeOriginalCleanup,
	getApprovedBio,
	getApprovedBiosAtPositions,
	getApprovalForRevision,
	getOriginalCleanupKeys,
	getPendingBio,
	isOriginalImageReferenced,
	finalizeRejection,
	listApprovedBios,
	listPendingBios,
	markRejectionNotified,
	rejectBio,
	savePendingBio,
	approvedBioSchema,
	pendingBioSchema,
	type PendingBio,
} from "./blobs"

const a: PendingBio = {
	position: 7,
	firstName: "A",
	lastName: "One",
	location: "Here",
	email: "a@test",
	bio: "A",
	originalImageUrl: "a.jpg",
	imageYear: 2027,
	submittedAt: "2026-01-01",
}
const b: PendingBio = {
	...a,
	firstName: "B",
	email: "b@test",
	originalImageUrl: "b.jpg",
	submittedAt: "2026-01-02",
}
const reviewed = {
	firstName: "Reviewed",
	lastName: "One",
	location: "Here",
	email: "a@test",
	bio: "reviewed",
}

describe("canonical bio transitions", () => {
	beforeEach(() => {
		mock.values.clear()
		mock.persistentValues.clear()
		vi.clearAllMocks()
	})

	it.each([
		["production", "production", "false", "persistentStore"],
		["local", undefined, "false", "store"],
		["test context", "test", "false", "store"],
		["deploy preview", "deploy-preview", "false", "store"],
		["branch deploy", "branch-deploy", "false", "store"],
		["Playwright production", "production", "true", "store"],
	] as const)(
		"isolates %s operations",
		async (_mode, context, playwright, expected) => {
			env.CONTEXT = context
			env.PLAYWRIGHT_TEST = playwright
			await savePendingBio(2027, a)
			const selected = mock[expected]
			const unselected =
				expected === "store" ? mock.persistentStore : mock.store
			expect(selected.setJSON).toHaveBeenCalled()
			expect(unselected.getWithMetadata).not.toHaveBeenCalled()
			expect(unselected.get).not.toHaveBeenCalled()
			expect(unselected.list).not.toHaveBeenCalled()
			expect(unselected.setJSON).not.toHaveBeenCalled()
		},
	)

	it("conflicts instead of mixing or deleting a concurrent replacement", async () => {
		await savePendingBio(2027, a)
		const reviewedA = await getPendingBio(2027, 7)
		await savePendingBio(2027, b)
		expect(
			await approveBio(
				2027,
				reviewedA!,
				"admin",
				"optimized-a.jpg",
				reviewed,
				[],
			),
		).toBeNull()
		expect(await getPendingBio(2027, 7)).toMatchObject(b)
		expect(await getApprovedBio(2027, 7)).toBeNull()
	})

	it("strongly point-reads approvals in authoritative order, filtering empty positions", async () => {
		mock.values.set("2027/state/8", {
			data: { approved: { ...a, position: 8, firstName: "Eight" } },
			etag: "eight",
		})
		mock.values.set("2027/state/3", {
			data: { approved: { ...a, position: 3, firstName: "Three" } },
			etag: "three",
		})

		const result = await getApprovedBiosAtPositions(2027, [8, 5, 3])

		expect(result.map(({ position }) => position)).toEqual([8, 3])
		expect(mock.store.getWithMetadata.mock.calls).toEqual(
			[8, 5, 3].map((position) => [
				`2027/state/${position}`,
				{ type: "json", consistency: "strong" },
			]),
		)
	})

	it("propagates any approval point-read failure", async () => {
		mock.store.getWithMetadata.mockImplementation(async (key: string) => {
			if (key === "2027/state/5") throw new Error("point read failed")
			return mock.values.get(key) ?? null
		})
		await expect(getApprovedBiosAtPositions(2027, [8, 5, 3])).rejects.toThrow(
			"point read failed",
		)
	})

	it("reject conflicts when B replaces A", async () => {
		await savePendingBio(2027, a)
		const reviewedA = await getPendingBio(2027, 7)
		await savePendingBio(2027, b)
		expect(await rejectBio(2027, 7, reviewedA!.revision, 3)).toBeNull()
		expect(await getPendingBio(2027, 7)).toMatchObject(b)
	})

	it("keeps an existing approval visible while a newer submission waits", async () => {
		await savePendingBio(2027, a)
		const pending = await getPendingBio(2027, 7)
		expect(
			await approveBio(
				2027,
				pending!,
				"admin",
				"optimized-a.jpg",
				reviewed,
				[],
			),
		).not.toBeNull()
		await savePendingBio(2027, b)
		expect(await getApprovedBio(2027, 7)).toMatchObject({
			firstName: "Reviewed",
			originalImageUrl: "a.jpg",
		})
		expect(await getPendingBio(2027, 7)).toMatchObject(b)
	})

	it("durably queues only unreferenced superseded original images for cleanup", async () => {
		const first = {
			...a,
			originalImageUrl: "originals/2027/first.jpg",
		}
		const second = {
			...b,
			originalImageUrl: "originals/2027/second.png",
		}
		await savePendingBio(2027, first)

		expect(await savePendingBio(2027, second)).toEqual([
			"originals/2027/first.jpg",
		])
		expect(await getOriginalCleanupKeys(2027, 7)).toEqual([
			"originals/2027/first.jpg",
		])
		expect(
			await isOriginalImageReferenced(2027, 7, "originals/2027/first.jpg"),
		).toBe(false)
		expect(
			await isOriginalImageReferenced(2027, 7, "originals/2027/second.png"),
		).toBe(true)

		expect(
			await completeOriginalCleanup(
				2027,
				7,
				"originals/2027/first.jpg",
			),
		).toBe(true)
		expect(await getOriginalCleanupKeys(2027, 7)).toEqual([])
	})

	it("never queues a superseded original that remains referenced by the approval", async () => {
		const original = {
			...a,
			originalImageUrl: "originals/2027/approved.jpg",
		}
		await savePendingBio(2027, original)
		const pending = await getPendingBio(2027, 7)
		await approveBio(2027, pending!, "admin", "optimized.jpg", reviewed, [])

		expect(await savePendingBio(2027, b)).toEqual([])
		expect(await getOriginalCleanupKeys(2027, 7)).toEqual([])
		expect(
			await isOriginalImageReferenced(
				2027,
				7,
				"originals/2027/approved.jpg",
			),
		).toBe(true)
	})

	it("preserves a cleanup receipt across a finalization CAS retry", async () => {
		await savePendingBio(2027, {
			...a,
			originalImageUrl: "originals/2027/old.jpg",
		})
		await savePendingBio(2027, b)
		mock.store.setJSON.mockClear()
		mock.store.setJSON.mockResolvedValueOnce({ modified: false, etag: "race" })

		expect(
			await completeOriginalCleanup(2027, 7, "originals/2027/old.jpg"),
		).toBe(true)
		expect(mock.store.setJSON).toHaveBeenCalledTimes(2)
		expect(await getOriginalCleanupKeys(2027, 7)).toEqual([])
	})

	it("retries a conflicted save against the concurrent canonical state", async () => {
		await savePendingBio(2027, a)
		const pending = await getPendingBio(2027, 7)
		await approveBio(2027, pending!, "admin", "optimized-a.jpg", reviewed, [])
		const approvedState = mock.values.get("2027/state/7")!.data as object
		mock.store.setJSON.mockImplementationOnce(async () => {
			mock.values.set("2027/state/7", {
				data: { ...approvedState, rejectedRevision: "concurrent-revision" },
				etag: "concurrent-etag",
			})
			return { modified: false, etag: "concurrent-etag" }
		})

		await savePendingBio(2027, b)

		expect(await getPendingBio(2027, 7)).toMatchObject(b)
		expect(await getApprovedBio(2027, 7)).toMatchObject({
			firstName: "Reviewed",
			originalImageUrl: "a.jpg",
		})
		expect(
			(mock.values.get("2027/state/7")!.data as Record<string, unknown>)
				.rejectedRevision,
		).toBe("concurrent-revision")
	})

	it("a failed conditional write leaves the canonical record coherent and retryable", async () => {
		await savePendingBio(2027, a)
		const pending = await getPendingBio(2027, 7)
		mock.store.setJSON.mockResolvedValueOnce({ modified: false, etag: "v1" })
		expect(
			await approveBio(2027, pending!, "admin", "optimized.jpg", reviewed, []),
		).toBeNull()
		expect(await getPendingBio(2027, 7)).toMatchObject(a)
		expect(
			await approveBio(2027, pending!, "admin", "optimized.jpg", reviewed, []),
		).not.toBeNull()
	})

	it("handles failed, thrown, and duplicate conditional transitions", async () => {
		await savePendingBio(2027, a)
		const pending = await getPendingBio(2027, 7)
		mock.store.setJSON.mockRejectedValueOnce(new Error("write failed"))
		await expect(
			approveBio(2027, pending!, "admin", "optimized.jpg", reviewed, []),
		).rejects.toThrow("write failed")
		mock.store.setJSON.mockResolvedValueOnce({ modified: false, etag: "v1" })
		expect(await rejectBio(2027, 7, pending!.revision, 3)).toBeNull()
		mock.store.setJSON.mockRejectedValueOnce(new Error("write failed"))
		await expect(rejectBio(2027, 7, pending!.revision, 3)).rejects.toThrow(
			"write failed",
		)
	})

	it("reports an applied approval retry but not after supersession", async () => {
		await savePendingBio(2027, a)
		const pending = await getPendingBio(2027, 7)
		expect(
			(await approveBio(2027, pending!, "admin", "optimized.jpg", reviewed, []))
				?.status,
		).toBe("applied")
		expect(
			(await approveBio(2027, pending!, "admin", "ignored.jpg", reviewed, []))
				?.status,
		).toBe("already-applied")
		expect(
			await getApprovalForRevision(2027, 7, pending!.revision),
		).not.toBeNull()
		await savePendingBio(2027, b)
		expect(await getApprovalForRevision(2027, 7, pending!.revision)).toBeNull()
	})

	it("returns the same rejection receipt for cleanup retries", async () => {
		await savePendingBio(2027, a)
		const pending = await getPendingBio(2027, 7)
		expect((await rejectBio(2027, 7, pending!.revision, 3))?.status).toBe(
			"applied",
		)
		expect((await rejectBio(2027, 7, pending!.revision, 3))?.status).toBe(
			"already-applied",
		)
	})

	it.each([
		["local historical", "src/images/people/2027/a.jpg"],
		["other season", "originals/2026/a.jpg"],
		["traversal", "originals/2027/../a.jpg"],
		["URL", "https://example.com/originals/2027/a.jpg"],
		["unsupported", "originals/2027/a.bmp"],
	])(
		"does not authorize cleanup for %s input",
		async (_label, originalImageUrl) => {
			await savePendingBio(2027, { ...a, originalImageUrl })
			const pending = await getPendingBio(2027, 7)
			const result = await rejectBio(2027, 7, pending!.revision, 3)
			expect(result?.status).toBe("applied")
			if (result?.status !== "finalized")
				expect(result?.receipt.cleanupKey).toBeUndefined()
		},
	)

	it.each(["avif", "gif", "heif", "jpeg", "jpg", "png", "webp"])(
		"authorizes exact current-season legacy .%s cleanup",
		async (extension) => {
			await savePendingBio(2027, {
				...a,
				originalImageUrl: `originals/2027/id.${extension}`,
			})
			const pending = await getPendingBio(2027, 7)
			const result = await rejectBio(2027, 7, pending!.revision, 3)
			expect(result).toMatchObject({
				receipt: { cleanupKey: `originals/2027/id.${extension}` },
			})
		},
	)

	it("stores, marks, and finalizes an exact safe cleanup receipt without removing a resubmission", async () => {
		await savePendingBio(2027, {
			...a,
			originalImageUrl: "originals/2027/id.heif",
		})
		const pending = await getPendingBio(2027, 7)
		const result = await rejectBio(2027, 7, pending!.revision, 3, " reason ")
		expect(result).toMatchObject({
			status: "applied",
			receipt: { cleanupKey: "originals/2027/id.heif", reason: "reason" },
		})
		await savePendingBio(2027, b)
		const bRevision = (await getPendingBio(2027, 7))!.revision
		expect(await rejectBio(2027, 7, bRevision, 3)).toBeNull()
		expect(await getPendingBio(2027, 7)).toMatchObject(b)
		expect(await markRejectionNotified(2027, 7, pending!.revision)).toBe(true)
		expect(
			await finalizeRejection(2027, 7, pending!.revision, "notified"),
		).toBe(true)
		expect(await getPendingBio(2027, 7)).toMatchObject(b)
	})

	it.each(["notified", "attempted"] as const)(
		"%s finalization CAS retry preserves a concurrently installed pending bio",
		async (notification) => {
			await savePendingBio(2027, a)
			const pending = await getPendingBio(2027, 7)
			await rejectBio(2027, 7, pending!.revision, 3)
			if (notification === "notified")
				await markRejectionNotified(2027, 7, pending!.revision)
			mock.store.setJSON.mockImplementationOnce(async () => {
				const current = mock.values.get("2027/state/7")!
				mock.values.set("2027/state/7", {
					data: { ...(current.data as object), pending: b },
					etag: "concurrent-b",
				})
				return { modified: false, etag: "concurrent-b" }
			})

			expect(
				await finalizeRejection(2027, 7, pending!.revision, notification),
			).toBe(true)
			expect(await getPendingBio(2027, 7)).toMatchObject(b)
			const state = mock.values.get("2027/state/7")!.data as Record<
				string,
				unknown
			>
			expect(state.rejectionReceipt).toBeUndefined()
			expect(state.rejectedRevision).toBe(pending!.revision)
		},
	)

	it("discovers distinct canonical and legacy positions and skips invalid suffixes", async () => {
		mock.values.set("2027/state/7", { data: { pending: a }, etag: "state-7" })
		const legacyPending = { ...b, position: 8, firstName: "Legacy pending" }
		const legacyApproved = {
			...a,
			position: 9,
			firstName: "Legacy approved",
			approvedBy: "old",
		}
		mock.store.list.mockImplementation(
			async (options?: { prefix?: string }) => ({
				blobs: options?.prefix?.endsWith("state/")
					? [{ key: "2027/state/7" }, { key: "2027/state/0" }]
					: options?.prefix?.endsWith("pending/")
						? [
								{ key: "2027/pending/8" },
								{ key: "2027/pending/not-a-position" },
								{ key: "2027/pending/9007199254740992" },
							]
						: [{ key: "2027/approved/9" }, { key: "2027/approved/-2" }],
			}),
		)
		mock.store.get.mockImplementation(async (key: string) => {
			if (key === "2027/pending/8") return legacyPending
			if (key === "2027/approved/9") return legacyApproved
			return null
		})
		expect(
			(await listPendingBios(2027)).map(({ position }) => position),
		).toEqual([7, 8])
		expect(
			(await listApprovedBios(2027)).map(({ position }) => position),
		).toEqual([9])
		expect(mock.store.getWithMetadata).not.toHaveBeenCalledWith(
			expect.stringMatching(/(?:NaN|9007199254740992|state\/0|state\/-2)$/),
			expect.anything(),
		)
	})

	it("strictly validates submitter and canonical state metadata", async () => {
		expect(pendingBioSchema.safeParse({ ...a, groups: ["cast"] }).success).toBe(
			false,
		)
		expect(approvedBioSchema.parse(a).groups).toBeUndefined()
		expect(approvedBioSchema.parse({ ...a, groups: [] }).groups).toEqual([])
		mock.values.set("2027/state/7", {
			data: { pending: a, unexpectedAdminMetadata: true },
			etag: "bad",
		})
		await expect(getPendingBio(2027, 7)).rejects.toThrow()
	})

	it("migrates legacy pending and approved together without deleting either", async () => {
		mock.store.get.mockImplementation(async (key: string) =>
			key.includes("pending")
				? a
				: key.includes("approved")
					? { ...a, approvedBy: "old" }
					: null,
		)
		const pending = await getPendingBio(2027, 7)
		expect(pending).toMatchObject(a)
		expect(pending?.revision).toBeTruthy()
		expect(await getApprovedBio(2027, 7)).toMatchObject({ approvedBy: "old" })
	})

	it("lazily migrates a legacy pending-only record and strips old approval metadata", async () => {
		mock.store.get.mockImplementation(async (key: string) =>
			key === "2027/pending/7"
				? {
						...a,
						optimizedImageUrl: "old.jpg",
						approvedAt: "old",
						approvedBy: "old",
					}
				: null,
		)
		const pending = await getPendingBio(2027, 7)
		expect(pending).toMatchObject(a)
		expect(pending).not.toHaveProperty("approvedBy")
		expect(pending).not.toHaveProperty("approvedAt")
		expect(pending).not.toHaveProperty("optimizedImageUrl")
		expect(await getApprovedBio(2027, 7)).toBeNull()
	})

	it("lazily migrates a legacy approved-only record", async () => {
		const legacyApproved = { ...a, approvedBy: "old" }
		mock.store.get.mockImplementation(async (key: string) =>
			key === "2027/approved/7" ? legacyApproved : null,
		)
		expect(await getPendingBio(2027, 7)).toBeNull()
		expect(await getApprovedBio(2027, 7)).toMatchObject(legacyApproved)
	})
})
