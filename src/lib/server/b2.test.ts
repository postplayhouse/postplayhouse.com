import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("$env/dynamic/private", () => ({
	env: {
		B2_APPLICATION_KEY_ID: "key-id",
		B2_APPLICATION_KEY: "secret",
		B2_TEST_BUCKET_ID: "bucket-id",
		B2_TEST_BUCKET_NAME: "bucket",
	},
}))
vi.mock("$lib/server/env", () => ({ isProduction: () => false }))

import { deleteFileFromB2 } from "./b2"

const json = (value: unknown, status = 200) =>
	new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json" },
	})

describe("deleteFileFromB2", () => {
	beforeEach(() => vi.restoreAllMocks())

	it("deletes every exact version across pages, skips lookalikes, and sends only required fields", async () => {
		const fetchMock = vi.spyOn(globalThis, "fetch")
		fetchMock
			.mockResolvedValueOnce(
				json({
					authorizationToken: "token",
					apiUrl: "https://api",
					allowed: {},
				}),
			)
			.mockResolvedValueOnce(
				json({
					files: [
						{
							fileName: "originals/2026/id.jpg",
							fileId: "1",
							action: "upload",
							size: 123,
						},
						{ fileName: "originals/2026/id.jpg.bak", fileId: "sibling" },
					],
					nextFileName: "originals/2026/id.jpg",
					nextFileId: "2",
				}),
			)
			.mockResolvedValueOnce(json({}))
			.mockResolvedValueOnce(
				json({ files: [{ fileName: "originals/2026/id.jpg", fileId: "2" }] }),
			)
			.mockResolvedValueOnce(json({}))

		await deleteFileFromB2("originals/2026/id.jpg")
		const calls = fetchMock.mock.calls
		expect(
			calls.filter(([url]) => String(url).includes("delete_file_version")),
		).toHaveLength(2)
		expect(JSON.parse(String(calls[3][1]?.body))).toMatchObject({
			startFileId: "2",
		})
		expect(JSON.parse(String(calls[2][1]?.body))).toEqual({
			fileName: "originals/2026/id.jpg",
			fileId: "1",
		})
		expect(
			calls
				.filter(([url]) => String(url).includes("delete_file_version"))
				.map((call) => JSON.parse(String(call[1]?.body)).fileId),
		).toEqual(["1", "2"])
		expect(calls[1][1]?.headers).toMatchObject({ Authorization: "token" })
		expect(String(calls[1][1]?.body)).not.toContain("secret")
	})

	it("treats an absent key as success", async () => {
		vi.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				json({
					authorizationToken: "token",
					apiUrl: "https://api",
					allowed: {},
				}),
			)
			.mockResolvedValueOnce(json({}, 404))
		await expect(
			deleteFileFromB2("originals/2026/id.jpg"),
		).resolves.toBeUndefined()
	})

	it.each([
		["list", 500],
		["delete", 503],
	] as const)("reports %s failures", async (kind, status) => {
		const mock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
			json({
				authorizationToken: "token",
				apiUrl: "https://api",
				allowed: {},
			}),
		)
		if (kind === "list") mock.mockResolvedValueOnce(json({}, status))
		else
			mock
				.mockResolvedValueOnce(
					json({ files: [{ fileName: "originals/2026/id.jpg", fileId: "1" }] }),
				)
				.mockResolvedValueOnce(json({}, status))
		await expect(deleteFileFromB2("originals/2026/id.jpg")).rejects.toThrow(
			String(status),
		)
	})

	it("succeeds without deleting when only a lookalike is returned", async () => {
		const mock = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				json({
					authorizationToken: "token",
					apiUrl: "https://api",
					allowed: {},
				}),
			)
			.mockResolvedValueOnce(
				json({
					files: [{ fileName: "originals/2026/id.jpg.bak", fileId: "1" }],
				}),
			)
		await expect(
			deleteFileFromB2("originals/2026/id.jpg"),
		).resolves.toBeUndefined()
		expect(mock).toHaveBeenCalledTimes(2)
	})

	it.each([undefined, ""])(
		"fails safely for an exact entry with malformed fileId %j",
		async (fileId) => {
			const mock = vi
				.spyOn(globalThis, "fetch")
				.mockResolvedValueOnce(
					json({
						authorizationToken: "token",
						apiUrl: "https://api",
						allowed: {},
					}),
				)
				.mockResolvedValueOnce(
					json({ files: [{ fileName: "originals/2026/id.jpg", fileId }] }),
				)
			await expect(deleteFileFromB2("originals/2026/id.jpg")).rejects.toThrow(
				"malformed exact file version",
			)
			expect(mock).toHaveBeenCalledTimes(2)
		},
	)
})
