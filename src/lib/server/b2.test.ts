import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ production: false, test: false }))
const b2Env = vi.hoisted(() => ({
	B2_APPLICATION_KEY_ID: "key-id-secret",
	B2_APPLICATION_KEY: "application-key-secret",
	B2_BUCKET_ID: "prod-id",
	B2_BUCKET_NAME: "prod-name",
	B2_TEST_BUCKET_ID: "test-id",
	B2_TEST_BUCKET_NAME: "test-name",
}))

vi.mock("$env/dynamic/private", () => ({
	env: b2Env,
}))
vi.mock("$lib/server/env", () => ({
	isProduction: () => state.production,
	isTest: () => state.test,
}))

import {
	deleteFileFromB2,
	downloadFromB2,
	getB2UploadCreds,
	uploadBufferToB2,
	uploadFileToB2,
} from "./b2"

const json = (value: unknown, status = 200) =>
	new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json" },
	})

const authResponse = () =>
	json({
		authorizationToken: "token",
		apiUrl: "https://api",
		downloadUrl: "https://download",
		allowed: {},
	})

beforeEach(() => {
	vi.restoreAllMocks()
	state.production = false
	state.test = false
	Object.assign(b2Env, {
		B2_APPLICATION_KEY_ID: "key-id-secret",
		B2_APPLICATION_KEY: "application-key-secret",
		B2_BUCKET_ID: "prod-id",
		B2_BUCKET_NAME: "prod-name",
		B2_TEST_BUCKET_ID: "test-id",
		B2_TEST_BUCKET_NAME: "test-name",
	})
})

describe("B2 storage isolation", () => {
	it.each([
		[false, false],
		[false, true],
		[true, true],
	])(
		"uses only test config when production=%s and Playwright=%s",
		async (production, test) => {
			state.production = production
			state.test = test
			const fetchMock = vi
				.spyOn(globalThis, "fetch")
				.mockResolvedValueOnce(authResponse())
				.mockResolvedValueOnce(
					json({
						uploadUrl: "https://upload",
						authorizationToken: "upload-token",
					}),
				)
			await getB2UploadCreds()
			expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
				bucketId: "test-id",
			})
			expect(String(fetchMock.mock.calls[0][1]?.headers)).not.toContain("prod")
		},
	)

	it("uses only production config in a production non-test process", async () => {
		state.production = true
		const fetchMock = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(authResponse())
			.mockResolvedValueOnce(
				json({
					uploadUrl: "https://upload",
					authorizationToken: "upload-token",
				}),
			)
		await getB2UploadCreds()
		expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
			bucketId: "prod-id",
		})
		fetchMock
			.mockReset()
			.mockResolvedValueOnce(authResponse())
			.mockResolvedValueOnce(new Response("contents"))
		await downloadFromB2("path/file.jpg")
		expect(fetchMock.mock.calls[1][0]).toBe(
			"https://download/file/prod-name/path/file.jpg",
		)
	})

	it("uses the selected name for download and selected ID for deletion", async () => {
		const fetchMock = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(authResponse())
			.mockResolvedValueOnce(new Response("contents"))
		await downloadFromB2("path/file.jpg")
		expect(fetchMock.mock.calls[1][0]).toBe(
			"https://download/file/test-name/path/file.jpg",
		)

		fetchMock
			.mockReset()
			.mockResolvedValueOnce(authResponse())
			.mockResolvedValueOnce(json({ files: [] }))
		await deleteFileFromB2("path/file.jpg")
		expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({
			bucketId: "test-id",
		})
	})

	it("file and buffer uploads use the same selected upload configuration", async () => {
		const fetchMock = vi.spyOn(globalThis, "fetch")
		for (const upload of [
			() => uploadBufferToB2(Buffer.from("x"), "buffer.jpg", "image/jpeg"),
			() =>
				uploadFileToB2(
					{
						type: "image/jpeg",
						size: 1,
						arrayBuffer: async () => new TextEncoder().encode("x").buffer,
					} as File,
					"file.jpg",
				),
		]) {
			fetchMock
				.mockResolvedValueOnce(authResponse())
				.mockResolvedValueOnce(
					json({
						uploadUrl: "https://upload",
						authorizationToken: "upload-token",
					}),
				)
				.mockResolvedValueOnce(json({ fileName: "stored.jpg" }))
			await upload()
		}
		const credentialBodies = fetchMock.mock.calls
			.filter(([url]) => String(url).includes("get_upload_url"))
			.map(([, init]) => JSON.parse(String(init?.body)))
		expect(credentialBodies).toEqual([
			{ bucketId: "test-id" },
			{ bucketId: "test-id" },
		])
	})

	it.each([
		[false, "B2_TEST_BUCKET_ID"],
		[false, "B2_TEST_BUCKET_NAME"],
		[false, "B2_APPLICATION_KEY_ID"],
		[false, "B2_APPLICATION_KEY"],
		[true, "B2_BUCKET_ID"],
		[true, "B2_BUCKET_NAME"],
	] as const)(
		"fails before fetch when production=%s lacks %s",
		async (production, key) => {
			state.production = production
			b2Env[key] = ""
			const fetchMock = vi.spyOn(globalThis, "fetch")
			const consoleLog = vi
				.spyOn(console, "log")
				.mockImplementation(() => undefined)
			const consoleError = vi
				.spyOn(console, "error")
				.mockImplementation(() => undefined)
			const operation = key.endsWith("NAME")
				? downloadFromB2("file")
				: getB2UploadCreds()
			const error = await operation.catch((reason: unknown) => reason)
			expect(error).toBeInstanceOf(Error)
			expect(fetchMock).not.toHaveBeenCalled()
			const output = [
				(error as Error).message,
				...consoleLog.mock.calls.flat(),
				...consoleError.mock.calls.flat(),
			].join(" ")
			for (const secret of ["key-id-secret", "application-key-secret"])
				expect(output).not.toContain(secret)
		},
	)

	it("does not expose credentials from provider failures", async () => {
		const consoleLog = vi
			.spyOn(console, "log")
			.mockImplementation(() => undefined)
		const consoleError = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined)
		vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
			new Response("key-id-secret application-key-secret", { status: 401 }),
		)
		const error = await getB2UploadCreds().catch((reason: unknown) => reason)
		const output = [
			(error as Error).message,
			...consoleLog.mock.calls.flat(),
			...consoleError.mock.calls.flat(),
		].join(" ")
		expect(output).not.toContain("key-id-secret")
		expect(output).not.toContain("application-key-secret")
	})
})

describe("deleteFileFromB2", () => {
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
