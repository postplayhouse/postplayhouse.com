import { error, json } from "@sveltejs/kit"
import * as site from "$data/site"
import data from "$data/_yaml"
import { getApprovedBiosAtPositions, type ApprovedBio } from "$lib/server/blobs"
import {
	getPeopleYamlSource,
	markerPositionLayout,
} from "$lib/server/bioMarkerPositions"
import type { RequestHandler } from "@sveltejs/kit"

const optimizedImagePath =
	/^optimized\/(\d{4})\/([A-Za-z0-9][A-Za-z0-9._-]*\.jpg)$/i

export function _approvedHeadshotUrl(
	optimizedImageUrl: string | undefined,
	year: number,
): string | undefined {
	const match = optimizedImageUrl?.match(optimizedImagePath)
	if (!match || Number(match[1]) !== year) return undefined
	return `/api/people/${year}/headshots/${encodeURIComponent(match[2])}`
}

export const GET: RequestHandler = async (req) => {
	const year = req.params["year"]
	if (!year) {
		return error(400, "Year parameter is required")
	}

	const yearNum = parseInt(year, 10)

	// Only serve current season - historical years are statically generated
	if (yearNum !== site.season) {
		return error(
			404,
			`API only serves current season (${site.season}). Historical data is prerendered.`,
		)
	}

	const people = data.people[year as keyof typeof data.people]

	if (!people) {
		return error(404, `No data found for year ${year}`)
	}

	const source = getPeopleYamlSource(year)
	if (!source) return failure(500, `No checked-in people YAML for ${year}`)
	let layout
	try {
		layout = markerPositionLayout(source, people)
	} catch (e) {
		console.error("Invalid people bio marker layout:", e)
		return failure(500, "People data is structurally invalid")
	}

	let approvedBios: ApprovedBio[]
	try {
		approvedBios = await getApprovedBiosAtPositions(
			yearNum,
			layout.map(({ position }) => position),
		)
	} catch (e) {
		console.error("Failed to read approved bios:", e)
		return failure(503, "Approved bios are temporarily unavailable")
	}

	let mergedPeople
	try {
		mergedPeople = _mergeBiosWithYaml(people, approvedBios, source, yearNum)
	} catch (e) {
		console.error("Failed to validate approved bio overlay:", e)
		return failure(500, "People data is structurally invalid")
	}

	const response = json({ site, people: mergedPeople })

	// Cache headers for CDN with tag-based purging
	response.headers.set("Cache-Control", "public, max-age=0")
	response.headers.set(
		"Netlify-CDN-Cache-Control",
		"public, max-age=86400, stale-while-revalidate=3600",
	)
	response.headers.set("Cache-Tag", `people-${year},bios`)
	response.headers.set("X-People-API-Health", "approved-storage-v1")

	return response
}

function failure(status: 500 | 503, message: string): Response {
	return json(
		{ message },
		{
			status,
			headers: {
				"Cache-Control": "private, no-store",
				"Netlify-CDN-Cache-Control": "no-store",
			},
		},
	)
}

/**
 * Merge approved bios from Netlify Blobs with YAML data.
 * Approved bios override YAML data for matching positions.
 */
export function _mergeBiosWithYaml(
	yamlPeople: YamlPerson[],
	approvedBios: ApprovedBio[],
	yamlSource: string,
	season: number,
): YamlPerson[] {
	// Create a map of approved bios by position for quick lookup
	const approvedByPosition = new Map<number, ApprovedBio>()
	for (const bio of approvedBios) {
		if (approvedByPosition.has(bio.position)) {
			throw new Error(
				`Multiple approved bios exist for position ${bio.position}`,
			)
		}
		approvedByPosition.set(bio.position, bio)
	}

	const layout = markerPositionLayout(yamlSource, yamlPeople)
	const markerPositions = new Set(layout.map(({ position }) => position))
	for (const position of approvedByPosition.keys()) {
		if (!markerPositions.has(position)) {
			throw new Error(`No bio marker exists for approved position ${position}`)
		}
	}

	const merged: YamlPerson[] = []
	for (const { position, personIndex } of layout) {
		const person = personIndex === null ? undefined : yamlPeople[personIndex]
		const approvedBio = approvedByPosition.get(position)
		if (!approvedBio) {
			if (person) merged.push(person)
			continue
		}
		const imageFile = _approvedHeadshotUrl(
			approvedBio.optimizedImageUrl,
			season,
		)
		merged.push({
			...person,
			...(approvedBio.groups !== undefined
				? { groups: approvedBio.groups }
				: {}),
			first_name: approvedBio.firstName,
			last_name: approvedBio.lastName,
			location: approvedBio.location,
			bio: approvedBio.bio,
			program_bio: approvedBio.programBio,
			staff_positions: approvedBio.staffPositions,
			production_positions: approvedBio.productionPositions,
			roles: approvedBio.roles,
			image_year: approvedBio.imageYear as Date.Year,
			...(imageFile ? { image_file: imageFile } : {}),
			bio_approved: true,
		})
	}

	// Existing source permits only a validated trailing, unmarked section (the board).
	const occupiedCount = layout.filter(
		({ personIndex }) => personIndex !== null,
	).length
	merged.push(...yamlPeople.slice(occupiedCount))
	return merged
}
