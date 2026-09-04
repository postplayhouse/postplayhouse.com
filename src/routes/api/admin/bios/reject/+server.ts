import { error, json } from "@sveltejs/kit"
import { z } from "zod"
import {
	individualPassphraseDetails,
	isAdmin,
} from "../../../bio-submission/passphraseHelpers.js"
import {
	finalizeRejection,
	markRejectionNotified,
	rejectBio,
} from "$lib/server/blobs"
import { deleteFileFromB2 } from "$lib/server/b2"
import { season } from "$data/seasons"
import { sendMessageToChatRoom } from "../../../basecamp.server"

const rejectionSchema = z
	.object({
		position: z.number().int().positive(),
		revision: z.string().min(1),
		reason: z.string().optional(),
	})
	.strict()

export const POST = async ({ request, fetch }) => {
	let adminPosition: number
	try {
		const details = individualPassphraseDetails(request)
		if (!details.correct) {
			return error(403, { message: "Invalid passphrase" })
		}
		adminPosition = details.position
	} catch {
		return error(403, { message: "Invalid passphrase" })
	}

	if (!isAdmin(adminPosition)) {
		return error(403, { message: "Admin access required" })
	}

	let body: unknown
	try {
		body = await request.json()
	} catch {
		return error(400, { message: "Invalid JSON body" })
	}

	const parsedBody = rejectionSchema.safeParse(body)
	if (!parsedBody.success) {
		return error(400, {
			message:
				"Body must contain a positive integer position and optional string reason",
		})
	}

	const { position, revision, reason } = parsedBody.data
	let transition
	try {
		transition = await rejectBio(
			season,
			position,
			revision,
			adminPosition,
			reason,
		)
	} catch (err) {
		console.error("Failed to fetch pending bio for rejection:", err)
		return error(500, { message: "Failed to fetch pending bio" })
	}

	if (!transition) {
		return error(409, {
			message: "Pending bio changed; rejection was not applied",
		})
	}
	if (transition.status === "finalized") return json({ success: true })
	const receipt = transition.receipt

	if (receipt.cleanupKey) {
		try {
			await deleteFileFromB2(receipt.cleanupKey)
		} catch (err) {
			console.error("Failed to clean up rejected bio original:", err)
			return error(503, {
				message: "Bio rejected, but original cleanup failed",
			})
		}
	}

	const content = [
		`Admin position ${receipt.adminPosition} rejected the bio submitted by ${receipt.firstName} ${receipt.lastName} (position ${receipt.position}, ${receipt.email}).`,
		"Discussion about this rejection belongs in Basecamp.",
		receipt.reason ? `Reason: ${receipt.reason}` : undefined,
	]
		.filter(Boolean)
		.join("\n")

	let notificationFailure: unknown
	try {
		if (!receipt.notified) {
			const response = await sendMessageToChatRoom(fetch, "admin", content)
			if (response && !response.ok) {
				throw new Error(`Basecamp returned ${response.status}`)
			}
			// A crash between this external call and the marker can duplicate a message;
			// no atomic transaction with Basecamp is available.
			if (!(await markRejectionNotified(season, position, revision)))
				throw new Error("Rejection notification marker conflicted")
		}
	} catch (err) {
		console.error("Failed to notify Basecamp of bio rejection:", err)
		notificationFailure = err
	}

	if (notificationFailure) {
		try {
			// The notification was attempted, so discard the PII-bearing receipt even
			// when delivery or its marker is uncertain. If this finalization fails, a
			// retry may attempt notification again because Basecamp is not transactional.
			if (!(await finalizeRejection(season, position, revision, "attempted")))
				throw new Error("Rejection finalization conflicted")
		} catch (err) {
			console.error(
				"Failed to finalize rejected bio after notification attempt:",
				err,
			)
			return error(503, {
				message:
					"Bio rejected, but notification and finalization state are uncertain; retry may notify again",
			})
		}
		return error(502, {
			message: "Bio rejected, but Basecamp notification failed",
		})
	}
	try {
		if (!(await finalizeRejection(season, position, revision, "notified")))
			throw new Error("Rejection finalization conflicted")
	} catch (err) {
		console.error("Failed to finalize rejected bio:", err)
		return error(503, { message: "Failed to finalize bio rejection; retry" })
	}

	return json({ success: true })
}
