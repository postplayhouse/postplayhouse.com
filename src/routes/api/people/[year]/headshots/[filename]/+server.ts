import { error } from "@sveltejs/kit"
import * as site from "$data/site"
import { downloadFromB2 } from "$lib/server/b2"
import { listApprovedBios } from "$lib/server/blobs"
import type { RequestHandler } from "./$types"

const safeFilename = /^[A-Za-z0-9][A-Za-z0-9._-]*\.jpg$/i

export const GET: RequestHandler = async ({ params }) => {
	const year = Number(params.year)
	const filename = params.filename
	if (year !== site.season || !safeFilename.test(filename))
		return error(404, "Headshot not found")

	const key = `optimized/${year}/${filename}`
	const approved = (await listApprovedBios(year)).some(
		(bio) => bio.optimizedImageUrl === key,
	)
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
