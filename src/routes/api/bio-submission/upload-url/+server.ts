import { json } from "@sveltejs/kit"

// Uploads now go through /api/bio-submission/submit so untrusted clients never
// receive B2 credentials or choose how many credentials the server creates.
export const GET = () =>
	json(
		{
			error: "Endpoint Retired",
			message: "Submit headshots through the bio submission form.",
		},
		{ status: 410 },
	)
