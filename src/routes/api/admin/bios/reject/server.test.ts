import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
	individualPassphraseDetails: vi.fn(),
	isAdmin: vi.fn(),
	rejectBio: vi.fn(),
	markRejectionNotified: vi.fn(),
	finalizeRejection: vi.fn(),
	deleteFileFromB2: vi.fn(),
	sendMessageToChatRoom: vi.fn(),
}))

vi.mock("../../../bio-submission/passphraseHelpers.js", () => ({
	individualPassphraseDetails: mocks.individualPassphraseDetails,
	isAdmin: mocks.isAdmin,
}))

vi.mock("$lib/server/blobs", () => ({
	rejectBio: mocks.rejectBio,
	markRejectionNotified: mocks.markRejectionNotified,
	finalizeRejection: mocks.finalizeRejection,
}))

vi.mock("$lib/server/b2", () => ({ deleteFileFromB2: mocks.deleteFileFromB2 }))

vi.mock("../../../basecamp.server", () => ({
	sendMessageToChatRoom: mocks.sendMessageToChatRoom,
}))

import { POST } from "./+server"

const pendingBio = {
	position: 12,
	firstName: "Pat",
	lastName: "Player",
	email: "pat@example.com",
}

function request(
	body: unknown = {
		position: 12,
		revision: "etag-1",
		reason: "Please revise it",
	},
) {
	return new Request("http://example.com/api/admin/bios/reject", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: typeof body === "string" ? body : JSON.stringify(body),
	})
}

async function post(body?: unknown) {
	return POST({ request: request(body), fetch } as Parameters<typeof POST>[0])
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.individualPassphraseDetails.mockReturnValue({
		correct: true,
		position: 3,
	})
	mocks.isAdmin.mockReturnValue(true)
	mocks.rejectBio.mockResolvedValue({
		status: "applied",
		receipt: {
			revision: "etag-1",
			...pendingBio,
			adminPosition: 3,
			reason: "Please revise it",
			notified: false,
		},
	})
	mocks.markRejectionNotified.mockResolvedValue(true)
	mocks.finalizeRejection.mockResolvedValue(true)
	mocks.sendMessageToChatRoom.mockResolvedValue(
		new Response(null, { status: 201 }),
	)
})

describe("POST /api/admin/bios/reject", () => {
	it("requires a valid admin passphrase", async () => {
		mocks.individualPassphraseDetails.mockReturnValue({ correct: false })
		await expect(post()).rejects.toMatchObject({
			status: 403,
			body: { message: "Invalid passphrase" },
		})

		mocks.individualPassphraseDetails.mockReturnValue({
			correct: true,
			position: 8,
		})
		mocks.isAdmin.mockReturnValue(false)
		await expect(post()).rejects.toMatchObject({
			status: 403,
			body: { message: "Admin access required" },
		})
	})

	it.each([
		["malformed JSON", "{"],
		["missing position", {}],
		["non-integer position", { position: 1.5 }],
		["non-positive position", { position: 0 }],
		["non-string reason", { position: 12, reason: 4 }],
	])("rejects %s", async (_description, body) => {
		await expect(post(body)).rejects.toMatchObject({ status: 400 })
		expect(mocks.rejectBio).not.toHaveBeenCalled()
	})

	it("returns 409 for a stale or duplicate rejection without notifying twice", async () => {
		mocks.rejectBio.mockResolvedValue(null)
		await expect(post()).rejects.toMatchObject({
			status: 409,
		})
		expect(mocks.deleteFileFromB2).not.toHaveBeenCalled()
		expect(mocks.sendMessageToChatRoom).not.toHaveBeenCalled()
	})

	it("returns idempotent success for an already-finalized revision", async () => {
		mocks.rejectBio.mockResolvedValue({ status: "finalized" })
		const response = await post()
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ success: true })
		expect(mocks.deleteFileFromB2).not.toHaveBeenCalled()
		expect(mocks.sendMessageToChatRoom).not.toHaveBeenCalled()
		expect(mocks.finalizeRejection).not.toHaveBeenCalled()
	})

	it("returns clear Blob transition failures", async () => {
		mocks.rejectBio.mockRejectedValueOnce(new Error("read unavailable"))
		await expect(post()).rejects.toMatchObject({
			status: 500,
			body: { message: "Failed to fetch pending bio" },
		})

		expect(mocks.sendMessageToChatRoom).not.toHaveBeenCalled()
	})

	it("transitions before notifying Basecamp and identifies both people", async () => {
		const order: string[] = []
		mocks.rejectBio.mockImplementation(async () => {
			order.push("transition")
			return {
				status: "applied",
				receipt: {
					revision: "etag-1",
					...pendingBio,
					adminPosition: 3,
					reason: "Please revise it",
					notified: false,
				},
			}
		})
		mocks.sendMessageToChatRoom.mockImplementation(async () => {
			order.push("notify")
			return new Response(null, { status: 201 })
		})

		const response = await post()

		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ success: true })
		expect(order).toEqual(["transition", "notify"])
		expect(mocks.sendMessageToChatRoom).toHaveBeenCalledWith(
			expect.any(Function),
			"admin",
			expect.stringContaining("Admin position 3"),
		)
		const message = mocks.sendMessageToChatRoom.mock.calls[0][2]
		expect(message).toContain("Pat Player (position 12, pat@example.com)")
		expect(message).toContain(
			"Discussion about this rejection belongs in Basecamp.",
		)
		expect(message).toContain("Reason: Please revise it")
	})

	it("finalizes storage before reporting a Basecamp notification failure", async () => {
		mocks.sendMessageToChatRoom.mockResolvedValue(
			new Response(null, { status: 503 }),
		)

		await expect(post()).rejects.toMatchObject({
			status: 502,
			body: { message: "Bio rejected, but Basecamp notification failed" },
		})
		expect(mocks.rejectBio).toHaveBeenCalledOnce()
		expect(mocks.sendMessageToChatRoom).toHaveBeenCalledOnce()
		expect(mocks.finalizeRejection).toHaveBeenCalledWith(
			expect.any(Number),
			12,
			"etag-1",
			"attempted",
		)
	})

	it("returns a retryable non-502 when finalization after Basecamp failure fails", async () => {
		mocks.sendMessageToChatRoom.mockRejectedValue(new Error("Basecamp down"))
		mocks.finalizeRejection.mockResolvedValue(false)
		await expect(post()).rejects.toMatchObject({ status: 503 })
	})

	it("best-effort finalizes after successful notification marker failure", async () => {
		mocks.markRejectionNotified.mockResolvedValue(false)
		await expect(post()).rejects.toMatchObject({ status: 502 })
		expect(mocks.finalizeRejection).toHaveBeenCalledWith(
			expect.any(Number),
			12,
			"etag-1",
			"attempted",
		)
	})

	it("succeeds when the non-production Basecamp helper performs no write", async () => {
		mocks.sendMessageToChatRoom.mockResolvedValue(undefined)
		mocks.rejectBio.mockResolvedValue({
			status: "applied",
			receipt: {
				revision: "etag-1",
				...pendingBio,
				adminPosition: 3,
				notified: false,
			},
		})
		const response = await post({ position: 12, revision: "etag-1" })

		expect(response.status).toBe(200)
		expect(mocks.rejectBio).toHaveBeenCalledOnce()
		const message = mocks.sendMessageToChatRoom.mock.calls[0][2]
		expect(message).not.toContain("Reason:")
	})

	it("cleans B2 before notifying and retries cleanup failures", async () => {
		const receipt = (await mocks.rejectBio())!.receipt
		mocks.rejectBio.mockResolvedValue({
			status: "already-applied",
			receipt: { ...receipt, cleanupKey: "originals/2026/id.jpg" },
		})
		mocks.deleteFileFromB2.mockRejectedValueOnce(new Error("B2 unavailable"))
		await expect(post()).rejects.toMatchObject({
			status: 503,
			body: { message: "Bio rejected, but original cleanup failed" },
		})
		expect(mocks.sendMessageToChatRoom).not.toHaveBeenCalled()
		expect(mocks.finalizeRejection).not.toHaveBeenCalled()
		await post()
		expect(mocks.deleteFileFromB2).toHaveBeenCalledTimes(2)
		expect(mocks.sendMessageToChatRoom).toHaveBeenCalledOnce()
	})

	it("does not repeat an already-recorded notification", async () => {
		const receipt = (await mocks.rejectBio())!.receipt
		mocks.rejectBio.mockResolvedValue({
			status: "already-applied",
			receipt: { ...receipt, notified: true },
		})
		await post()
		expect(mocks.sendMessageToChatRoom).not.toHaveBeenCalled()
		expect(mocks.finalizeRejection).toHaveBeenCalledOnce()
	})
})
