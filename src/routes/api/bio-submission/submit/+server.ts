import { json } from "@sveltejs/kit"
import { individualPassphraseDetails } from "../passphraseHelpers"
import {
	completeOriginalCleanup,
	getOriginalCleanupKeys,
	isOriginalImageReferenced,
	pendingBioSchema,
	savePendingBio,
} from "$lib/server/blobs"
import { deleteFileFromB2, uploadBufferToB2 } from "$lib/server/b2"
import { approvedHistoricalHeadshot } from "$lib/server/bio-headshots"
import { validateHeadshotUpload } from "$lib/server/imageProcessing"
import * as site from "$data/site"
import { randomUUID } from "node:crypto"

const allowedFields = new Set([
	"firstName",
	"lastName",
	"location",
	"email",
	"bio",
	"programBio",
	"staffPositions",
	"productionPositions",
	"roles",
	"imageFile",
	"useOldHeadshot",
	"oldImageSrcPath",
])

function bad(message: string) {
	return json({ error: "Invalid Submission", message }, { status: 400 })
}

function stringField(fd: FormData, name: string, required = false) {
	const values = fd.getAll(name)
	if (
		values.length > 1 ||
		(values[0] !== undefined && typeof values[0] !== "string")
	)
		throw new Error(`${name} must be a string`)
	const value = values[0]?.trim()
	if (required && !value) throw new Error(`${name} is required`)
	return value || undefined
}

function jsonField(fd: FormData, name: string) {
	const value = stringField(fd, name)
	if (!value) return undefined
	try {
		return JSON.parse(value) as unknown
	} catch {
		throw new Error(`${name} must be valid JSON`)
	}
}

function parseSubmission(fd: FormData, position: number) {
	for (const key of fd.keys())
		if (!allowedFields.has(key))
			throw new Error(`${key} is not an allowed field`)
	const firstName = stringField(fd, "firstName", true)!
	const lastName = stringField(fd, "lastName", true)!
	const location = stringField(fd, "location", true)!
	const email = stringField(fd, "email", true)!
	const bio = stringField(fd, "bio", true)!
	const useOldValue = stringField(fd, "useOldHeadshot", true)
	if (useOldValue !== "true" && useOldValue !== "false")
		throw new Error("useOldHeadshot must be true or false")
	const useOldHeadshot = useOldValue === "true"
	const oldImageSrcPath = stringField(fd, "oldImageSrcPath")
	const imageValues = fd.getAll("imageFile")
	if (
		imageValues.length > 1 ||
		(imageValues[0] !== undefined && !(imageValues[0] instanceof File))
	)
		throw new Error("imageFile must be a file")
	const imageFile = imageValues[0] as File | undefined
	if (useOldHeadshot === Boolean(imageFile))
		throw new Error("Choose exactly one headshot source")
	if (!useOldHeadshot && oldImageSrcPath)
		throw new Error("An old image path requires old-headshot mode")

	let originalImageUrl = "pending-upload"
	let imageYear = site.season
	if (useOldHeadshot) {
		const prefix = "src/images/people/"
		if (!oldImageSrcPath?.startsWith(prefix))
			throw new Error("Invalid old headshot path")
		const approved = approvedHistoricalHeadshot(
			oldImageSrcPath.slice(prefix.length),
		)
		if (!approved || oldImageSrcPath !== `${prefix}${approved.id}`)
			throw new Error("Invalid old headshot path")
		originalImageUrl = `${prefix}${approved.id}`
		imageYear = Number(approved.id.slice(0, 4))
	}

	// This validates every persisted property before image decoding or external access.
	const pendingBio = pendingBioSchema.parse({
		position,
		firstName,
		lastName,
		location,
		email,
		bio,
		programBio: stringField(fd, "programBio"),
		staffPositions: jsonField(fd, "staffPositions"),
		productionPositions: jsonField(fd, "productionPositions"),
		roles: jsonField(fd, "roles"),
		originalImageUrl,
		imageYear,
		submittedAt: new Date().toISOString(),
	})
	return { pendingBio, imageFile }
}

export const POST = async ({ request }) => {
	const { correct, position } = individualPassphraseDetails(request)

	if (!correct) {
		return json(
			{
				error: "Invalid Passphrase",
				message: "The passphrase you gave was incorrect.",
			},
			{ status: 403 },
		)
	}

	const fd = await request.formData()
	let parsed: ReturnType<typeof parseSubmission>
	try {
		parsed = parseSubmission(fd, position)
	} catch (cause) {
		return bad(cause instanceof Error ? cause.message : "Invalid submission")
	}

	let pendingBio = parsed.pendingBio
	let uploadedKey: string | undefined
	if (parsed.imageFile) {
		let validatedImage: Awaited<ReturnType<typeof validateHeadshotUpload>>
		try {
			validatedImage = await validateHeadshotUpload(parsed.imageFile)
		} catch (cause) {
			return bad(cause instanceof Error ? cause.message : "Invalid image")
		}
		const key = `originals/${site.season}/${randomUUID()}.${validatedImage.extension}`
		try {
			const returnedKey = await uploadBufferToB2(
				validatedImage.buffer,
				key,
				validatedImage.contentType,
			)
			if (returnedKey !== key)
				throw new Error("B2 returned an unexpected image key")
			uploadedKey = key
		} catch (err) {
			console.error("B2 upload error:", err)
			return json(
				{
					error: "Upload Failed",
					message: "Failed to upload image. Please try again.",
				},
				{ status: 500 },
			)
		}
		pendingBio = pendingBioSchema.parse({
			...pendingBio,
			originalImageUrl: key,
		})
	}

	let cleanupKeys: string[]
	try {
		cleanupKeys = await savePendingBio(site.season, pendingBio)
	} catch (err) {
		console.error("Blobs save error:", err)
		if (uploadedKey) {
			try {
				if (
					await isOriginalImageReferenced(
						site.season,
						pendingBio.position,
						uploadedKey,
					)
				) {
					// A conditional write can succeed remotely even if its response is lost.
					cleanupKeys = await getOriginalCleanupKeys(
						site.season,
						pendingBio.position,
					)
				} else {
					await deleteFileFromB2(uploadedKey)
					return json(
						{
							error: "Save Failed",
							message: "Failed to save bio. Please try again.",
						},
						{ status: 500 },
					)
				}
			} catch (cleanupError) {
				console.error("B2 cleanup error after Blob save failure:", cleanupError)
				return json(
					{
						error: "Save Failed",
						message: "Failed to save bio. Please try again.",
					},
					{ status: 500 },
				)
			}
		} else {
			return json(
				{
					error: "Save Failed",
					message: "Failed to save bio. Please try again.",
				},
				{ status: 500 },
			)
		}
	}

	try {
		for (const key of cleanupKeys) {
			await deleteFileFromB2(key)
			if (
				!(await completeOriginalCleanup(
					site.season,
					pendingBio.position,
					key,
				))
			)
				throw new Error("Superseded image became referenced during cleanup")
		}
	} catch (err) {
		console.error("Superseded B2 cleanup error:", err)
		return json(
			{
				error: "Cleanup Failed",
				message:
					"Your bio was saved, but an older headshot could not be cleaned up. Please try again.",
			},
			{ status: 500 },
		)
	}

	return json({
		success: true,
		message: "Bio submitted successfully and is pending approval.",
	})
}
