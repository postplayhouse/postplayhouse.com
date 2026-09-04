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
	getApprovedBio,
	getApprovalForRevision,
	getPendingBio,
	listApprovedBios,
	listPendingBios,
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

	it("reject conflicts when B replaces A", async () => {
		await savePendingBio(2027, a)
		const reviewedA = await getPendingBio(2027, 7)
		await savePendingBio(2027, b)
		expect(await rejectBio(2027, 7, reviewedA!.revision)).toBeNull()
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
		expect(await rejectBio(2027, 7, pending!.revision)).toBeNull()
		mock.store.setJSON.mockRejectedValueOnce(new Error("write failed"))
		await expect(rejectBio(2027, 7, pending!.revision)).rejects.toThrow(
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

	it("does not apply the same rejection twice", async () => {
		await savePendingBio(2027, a)
		const pending = await getPendingBio(2027, 7)
		expect((await rejectBio(2027, 7, pending!.revision))?.status).toBe(
			"applied",
		)
		expect(await rejectBio(2027, 7, pending!.revision)).toBeNull()
	})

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
