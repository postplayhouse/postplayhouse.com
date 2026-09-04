import { error } from "@sveltejs/kit"
import * as site from "$data/site"
import data from "$data/_yaml"
import { downloadFromB2 } from "$lib/server/b2"
import { getApprovedBiosAtPositions } from "$lib/server/blobs"
import {
	getPeopleYamlSource,
	markerPositionLayout,
} from "$lib/server/bioMarkerPositions"
import type { RequestHandler } from "./$types"

const safeFilename = /^[A-Za-z0-9][A-Za-z0-9._-]*\.jpg$/i

export const GET: RequestHandler = async ({ params }) => {
	const year = Number(params.year)
	const filename = params.filename
	if (year !== site.season || !safeFilename.test(filename))
		return error(404, "Headshot not found")

	const key = `optimized/${year}/${filename}`
	const people = data.people[String(year) as keyof typeof data.people]
	const source = getPeopleYamlSource(String(year))
	if (!people || !source) return error(500, "People data is unavailable")
	let positions: number[]
	try {
		positions = markerPositionLayout(source, people).map(
			({ position }) => position,
		)
	} catch (cause) {
		console.error(
			"Invalid people marker layout for headshot authorization",
			cause,
		)
		return error(500, "People data is structurally invalid")
	}
	let approvedBios
	try {
		approvedBios = await getApprovedBiosAtPositions(year, positions)
	} catch (cause) {
		console.error("Failed to read approvals for headshot authorization", cause)
		return new Response("Approved bios are temporarily unavailable", {
			status: 503,
			headers: {
				"Cache-Control": "private, no-store",
				"Netlify-CDN-Cache-Control": "no-store",
			},
		})
	}
	const approved = approvedBios.some((bio) => bio.optimizedImageUrl === key)
	if (!approved) return error(404, "Headshot not found")

	const image = await downloadFromB2(key)
	return new Response(new Uint8Array(image), {
		headers: {
			// Approval can be revoked, so do not retain publicly accessible bytes.
			"Cache-Control": "private, no-store",
			"Content-Type": "image/jpeg",
			"X-Content-Type-Options": "nosniff",
		},
	})
}
