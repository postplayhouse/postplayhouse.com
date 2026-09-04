import { env } from "$env/dynamic/private"
import { isProduction, isTest } from "$lib/server/env"

// B2 authorize account response type
interface AuthorizeAccountSuccessResponse {
	accountId: string
	authorizationToken: string
	absoluteMinimumPartSize: number
	allowed: {
		capabilities: string[]
		bucketId?: string
		bucketName?: string
		namePrefix?: string
	}
	apiUrl: string
	downloadUrl: string
	recommendedPartSize: number
}

/**
 * Get B2 configuration based on environment.
 * Uses test bucket for dev/test, production bucket for production.
 */
function getB2Config() {
	const useProductionBucket = isProduction() && !isTest()
	return {
		keyId: env["B2_APPLICATION_KEY_ID"] ?? "",
		key: env["B2_APPLICATION_KEY"] ?? "",
		bucketId: useProductionBucket
			? (env["B2_BUCKET_ID"] ?? "")
			: (env["B2_TEST_BUCKET_ID"] ?? ""),
		bucketName: useProductionBucket
			? (env["B2_BUCKET_NAME"] ?? "")
			: (env["B2_TEST_BUCKET_NAME"] ?? ""),
	}
}

type B2Config = ReturnType<typeof getB2Config>

function validateB2Config(
	config: B2Config,
	required: ("bucketId" | "bucketName")[],
): void {
	const missing = ["keyId", "key", ...required].filter(
		(field) => !config[field as keyof B2Config],
	)
	if (missing.length > 0)
		throw new Error(`B2 configuration is missing: ${missing.join(", ")}`)
}

function base64Encode(str: string): string {
	return Buffer.from(str).toString("base64")
}

/**
 * Authorize with B2 and get API URL + auth token.
 * Token is valid for 24 hours.
 */
async function authorizeB2(
	config: B2Config,
): Promise<AuthorizeAccountSuccessResponse> {
	const auth = "Basic " + base64Encode(`${config.keyId}:${config.key}`)

	const resp = await fetch(
		"https://api.backblazeb2.com/b2api/v2/b2_authorize_account",
		{
			headers: { Authorization: auth },
			method: "GET",
		},
	)

	if (!resp.ok) {
		throw new Error(`Could not authorize B2 account: ${resp.status}`)
	}

	return resp.json()
}

/**
 * Get upload credentials (URL + token) for the configured bucket.
 */
export async function getB2UploadCreds(): Promise<{
	uploadUrl: string
	authorizationToken: string
}> {
	const config = getB2Config()
	validateB2Config(config, ["bucketId"])
	return getB2UploadCredsForConfig(config)
}

async function getB2UploadCredsForConfig(config: B2Config): Promise<{
	uploadUrl: string
	authorizationToken: string
}> {
	const authData = await authorizeB2(config)

	const resp = await fetch(authData.apiUrl + "/b2api/v2/b2_get_upload_url", {
		method: "POST",
		body: JSON.stringify({ bucketId: config.bucketId }),
		headers: { Authorization: authData.authorizationToken },
	})

	if (!resp.ok) {
		throw new Error(`Could not get B2 upload URL: ${resp.status}`)
	}

	const { uploadUrl, authorizationToken } = (await resp.json()) as {
		uploadUrl: string
		authorizationToken: string
	}

	return { uploadUrl, authorizationToken }
}

/**
 * Upload a File to B2.
 * @param file - The File object to upload
 * @param fileName - The path/name for the file in B2 (e.g., "originals/2026/john-doe.jpg")
 * @returns The fileName as stored in B2
 */
export async function uploadFileToB2(
	file: File,
	fileName: string,
): Promise<string> {
	const config = getB2Config()
	validateB2Config(config, ["bucketId"])
	const { uploadUrl, authorizationToken } =
		await getB2UploadCredsForConfig(config)

	// Convert File to ArrayBuffer for Node.js fetch compatibility
	const arrayBuffer = await file.arrayBuffer()

	const resp = await fetch(uploadUrl, {
		method: "POST",
		headers: {
			"Content-Type": file.type,
			Authorization: authorizationToken,
			"X-Bz-Content-Sha1": "do_not_verify",
			"X-Bz-File-Name": encodeURIComponent(fileName),
			"Content-Length": file.size.toString(),
		},
		body: arrayBuffer,
	})

	if (!resp.ok) {
		throw new Error(`Could not upload file to B2: ${resp.status}`)
	}

	const result = (await resp.json()) as { fileName: string }
	return result.fileName
}

/**
 * Upload a Buffer to B2 (useful for processed images).
 * @param buffer - The Buffer to upload
 * @param fileName - The path/name for the file in B2
 * @param contentType - MIME type (e.g., "image/jpeg")
 * @returns The fileName as stored in B2
 */
export async function uploadBufferToB2(
	buffer: Buffer,
	fileName: string,
	contentType: string,
): Promise<string> {
	const config = getB2Config()
	validateB2Config(config, ["bucketId"])
	const { uploadUrl, authorizationToken } =
		await getB2UploadCredsForConfig(config)

	// Convert Buffer to Uint8Array for fetch compatibility
	const uint8Array = new Uint8Array(buffer)

	const resp = await fetch(uploadUrl, {
		method: "POST",
		headers: {
			"Content-Type": contentType,
			Authorization: authorizationToken,
			"X-Bz-Content-Sha1": "do_not_verify",
			"X-Bz-File-Name": encodeURIComponent(fileName),
			"Content-Length": buffer.length.toString(),
		},
		body: uint8Array,
	})

	if (!resp.ok) {
		throw new Error(`Could not upload buffer to B2: ${resp.status}`)
	}

	const result = (await resp.json()) as { fileName: string }
	return result.fileName
}

/**
 * Download a file from B2.
 * @param filePath - The path/name of the file in B2
 * @returns The file contents as a Buffer
 */
export async function downloadFromB2(filePath: string): Promise<Buffer> {
	const config = getB2Config()
	validateB2Config(config, ["bucketName"])
	const authData = await authorizeB2(config)

	// B2 download URL format: {downloadUrl}/file/{bucketName}/{fileName}
	const downloadUrl = `${authData.downloadUrl}/file/${config.bucketName}/${filePath}`

	const resp = await fetch(downloadUrl, {
		headers: { Authorization: authData.authorizationToken },
	})

	if (!resp.ok) {
		throw new Error(`Could not download file from B2: ${resp.status}`)
	}

	return Buffer.from(await resp.arrayBuffer())
}

/** Deletes every version of one exact B2 key. Callers must validate ownership. */
export async function deleteFileFromB2(fileName: string): Promise<void> {
	const config = getB2Config()
	validateB2Config(config, ["bucketId"])
	const auth = await authorizeB2(config)
	let startFileName: string | undefined = fileName
	let startFileId: string | undefined
	const seenCursors = new Set<string>()

	for (;;) {
		const response = await fetch(
			auth.apiUrl + "/b2api/v2/b2_list_file_versions",
			{
				method: "POST",
				headers: {
					Authorization: auth.authorizationToken,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					bucketId: config.bucketId,
					startFileName,
					...(startFileId ? { startFileId } : {}),
					prefix: fileName,
					maxFileCount: 1000,
				}),
			},
		)
		if (response.status === 404) return
		if (!response.ok)
			throw new Error(`Could not list B2 file versions: ${response.status}`)
		const page = (await response.json()) as {
			files: { fileName: string; fileId: string }[]
			nextFileName?: string | null
			nextFileId?: string | null
		}
		for (const file of page.files) {
			if (file.fileName !== fileName) continue
			if (
				typeof file.fileName !== "string" ||
				file.fileName.length === 0 ||
				typeof file.fileId !== "string" ||
				file.fileId.length === 0
			)
				throw new Error("B2 returned a malformed exact file version")
			const deleted = await fetch(
				auth.apiUrl + "/b2api/v2/b2_delete_file_version",
				{
					method: "POST",
					headers: {
						Authorization: auth.authorizationToken,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						fileName: file.fileName,
						fileId: file.fileId,
					}),
				},
			)
			if (deleted.status !== 404 && !deleted.ok)
				throw new Error(`Could not delete B2 file version: ${deleted.status}`)
		}
		if (!page.nextFileName) return
		const cursor = `${page.nextFileName}\0${page.nextFileId ?? ""}`
		if (seenCursors.has(cursor))
			throw new Error("B2 file version pagination repeated a cursor")
		seenCursors.add(cursor)
		startFileName = page.nextFileName
		startFileId = page.nextFileId ?? undefined
	}
}

/**
 * Get the public URL for a file in B2.
 * Note: This assumes the bucket has public access enabled.
 * @param filePath - The path/name of the file in B2
 * @returns The public URL
 */
export function getB2PublicUrl(filePath: string): string {
	const config = getB2Config()
	if (!config.bucketName)
		throw new Error("B2 configuration is missing: bucketName")
	// Standard B2 public URL format
	return `https://f002.backblazeb2.com/file/${config.bucketName}/${filePath}`
}
