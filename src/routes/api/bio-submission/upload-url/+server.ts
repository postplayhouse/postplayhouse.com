import { getB2UploadCreds } from "$lib/server/b2"
import { json } from "@sveltejs/kit"
import { individualPassphraseDetails } from "../passphraseHelpers"

type FinalResponse = Array<Awaited<ReturnType<typeof getB2UploadCreds>>>

export const GET = async ({ request }) => {
	if (!individualPassphraseDetails(request).correct)
		return new Response("", { status: 403 })

	const url = new URL(request.url)
	const count = Number(url.searchParams.get("count")) || 1

	const responses: FinalResponse = []

	for (const _ of Array.from({ length: count })) {
		responses.push(await getB2UploadCreds())
	}

	return json(responses)
}
