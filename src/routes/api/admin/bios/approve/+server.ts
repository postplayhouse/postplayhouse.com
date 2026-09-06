import { json, error } from "@sveltejs/kit"
import {
	individualPassphraseDetails,
	isAdmin,
} from "../../../bio-submission/passphraseHelpers.js"
import {
	getPendingBio,
	getApprovalForRevision,
	approveBio,
} from "$lib/server/blobs"
import { approveBioRequestSchema } from "$lib/bios"
import { checkedInGroups } from "$lib/server/bioMetadata"
import {
	deleteFileFromB2,
	downloadFromB2,
	uploadBufferToB2,
} from "$lib/server/b2"
import {
	processHeadshotImage,
	getOptimizedImagePath,
} from "$lib/server/imageProcessing"
import { season } from "$data/seasons"
import { createHash } from "node:crypto"
import { fetchPublishedHistoricalHeadshot } from "$lib/server/bio-headshots"

async function recoverApprovalOrDelete(
	position: number,
	revision: string,
	optimizedPath: string,
) {
	const priorApproval = await getApprovalForRevision(season, position, revision)
	if (priorApproval?.optimizedImageUrl === optimizedPath) return priorApproval
	await deleteFileFromB2(optimizedPath)
	return null
}

export const POST = async ({ request, fetch }) => {
	// Validate admin access
	let adminPosition: number
	try {
		const { correct, position } = individualPassphraseDetails(request)
		if (!correct) {
			return error(403, { message: "Invalid passphrase" })
		}
		adminPosition = position
	} catch (err) {
		return error(403, { message: "Invalid passphrase" })
	}

	if (!isAdmin(adminPosition)) {
		return error(403, { message: "Admin access required" })
	}

	let body
	try {
		body = approveBioRequestSchema.parse(await request.json())
	} catch {
		return error(400, { message: "Invalid approval request" })
	}
	const bioPosition = body.position

	// Fetch the pending bio
	const pendingBio = await getPendingBio(season, bioPosition)

	if (!pendingBio) {
		const priorApproval = await getApprovalForRevision(
			season,
			bioPosition,
			body.revision,
		)
		if (priorApproval) {
			return json({
				success: true,
				bio: priorApproval,
				optimizedImageUrl: priorApproval.optimizedImageUrl,
			})
		}
		return error(404, { message: "Pending bio not found" })
	}
	if (pendingBio.revision !== body.revision) {
		return error(409, {
			message: "Pending bio changed; reload before approving",
		})
	}

	try {
		// Step 1: Fetch original image
		let imageBuffer: Buffer

		if (pendingBio.originalImageUrl.startsWith("src/images/")) {
			// Historical headshots are published client assets, not function files.
			const historicalImage = await fetchPublishedHistoricalHeadshot(
				pendingBio.originalImageUrl,
				fetch,
			)
			if (!historicalImage) throw new Error("Invalid historical headshot path")
			imageBuffer = historicalImage
		} else {
			// New upload from B2
			imageBuffer = await downloadFromB2(pendingBio.originalImageUrl)
		}

		// Step 2: Process image with Sharp
		const optimizedBuffer = await processHeadshotImage(imageBuffer)

		// Step 3: Upload optimized image to B2
		const baseOptimizedPath = getOptimizedImagePath(
			season,
			pendingBio.firstName,
			pendingBio.lastName,
		)
		// ETags are opaque and may contain unsafe path characters. A digest keeps
		// each reviewed revision immutable while retaining the legacy path shape.
		const revisionToken = createHash("sha256")
			.update(pendingBio.revision)
			.digest("hex")
			.slice(0, 20)
		const optimizedPath = baseOptimizedPath.replace(
			/\.jpg$/,
			`-${revisionToken}.jpg`,
		)
		const uploadedPath = await uploadBufferToB2(
			optimizedBuffer,
			optimizedPath,
			"image/jpeg",
		)
		if (uploadedPath !== optimizedPath)
			throw new Error("B2 returned an unexpected optimized image key")

		// Step 4: Move bio to approved status
		const approvedBy = `admin-position-${adminPosition}`
		let approvedBio: Awaited<ReturnType<typeof approveBio>>
		try {
			approvedBio = await approveBio(
				season,
				pendingBio,
				approvedBy,
				optimizedPath,
				body.reviewed,
				body.metadata.groups ?? checkedInGroups(season, bioPosition),
			)
		} catch (cause) {
			const recovered = await recoverApprovalOrDelete(
				bioPosition,
				pendingBio.revision,
				optimizedPath,
			)
			if (recovered) {
				return json({
					success: true,
					bio: recovered,
					optimizedImageUrl: recovered.optimizedImageUrl,
				})
			}
			throw cause
		}
		if (!approvedBio) {
			const recovered = await recoverApprovalOrDelete(
				bioPosition,
				pendingBio.revision,
				optimizedPath,
			)
			if (recovered) {
				return json({
					success: true,
					bio: recovered,
					optimizedImageUrl: recovered.optimizedImageUrl,
				})
			}
			return json(
				{ message: "Pending bio changed; approval was not applied" },
				{ status: 409 },
			)
		}

		return json({
			success: true,
			bio: approvedBio.bio,
			optimizedImageUrl: optimizedPath,
		})
	} catch (err) {
		console.error("Failed to approve bio:", err)
		return error(500, {
			message: `Failed to approve bio: ${err instanceof Error ? err.message : "Unknown error"}`,
		})
	}
}
