import yaml from "js-yaml"
import { isDeepStrictEqual } from "node:util"

const peopleYamlFiles = import.meta.glob<string>("/src/data/people/*.yml", {
	eager: true,
	query: "?raw",
	import: "default",
})

export class BioMarkerError extends Error {}

export type BioMarkerPosition = {
	position: number
	/** Index in the parsed people array, or null when the marker is empty. */
	personIndex: number | null
}

export function getPeopleYamlSource(year: string): string | undefined {
	return peopleYamlFiles[`/src/data/people/${year}.yml`]
}

/**
 * Relate submission marker IDs to indices in the parsed people array. Empty
 * marker blocks intentionally consume no array entry.
 */
export function markerPositionLayout(
	source: string,
	people: readonly unknown[],
): BioMarkerPosition[] {
	const lines = source.replaceAll("\r\n", "\n").split("\n")
	const positions = new Map<number, number>()
	const layout: BioMarkerPosition[] = []
	let open: { position: number; body: string[] } | undefined
	let personIndex = 0
	let sawMarker = false
	const beforeMarkers: string[] = []
	const afterMarkers: string[] = []

	for (const line of lines) {
		const marker = /^# (start|end) __(\d+)__$/.exec(line)
		if (!marker && /^# (?:start|end)\b/.test(line)) {
			throw new BioMarkerError(`Malformed bio marker: ${line}`)
		}
		if (!marker) {
			if (open) open.body.push(line)
			else if (sawMarker) afterMarkers.push(line)
			else beforeMarkers.push(line)
			continue
		}

		const position = Number(marker[2])
		if (!Number.isSafeInteger(position) || position < 1) {
			throw new BioMarkerError(`Invalid bio marker position ${marker[2]}`)
		}

		if (marker[1] === "start") {
			if (open || positions.has(position)) {
				throw new BioMarkerError(
					`Duplicate or nested marker for position ${position}`,
				)
			}
			if (sawMarker) {
				assertNoPeopleOutsideMarkers(afterMarkers.join("\n"), "between")
				afterMarkers.length = 0
			}
			sawMarker = true
			open = { position, body: [] }
			continue
		}

		if (!open || open.position !== position) {
			throw new BioMarkerError(`Unmatched end marker for position ${position}`)
		}
		if (positions.has(position)) {
			throw new BioMarkerError(`Duplicate marker for position ${position}`)
		}

		const body = open.body.join("\n")
		open = undefined
		if (!body.trim()) {
			positions.set(position, -1)
			layout.push({ position, personIndex: null })
			continue
		}

		let parsed: unknown
		try {
			parsed = yaml.load(body, { schema: yaml.JSON_SCHEMA })
		} catch {
			throw new BioMarkerError(`Invalid YAML in marker position ${position}`)
		}
		if (!Array.isArray(parsed) || parsed.length !== 1) {
			throw new BioMarkerError(`Invalid record in marker position ${position}`)
		}
		if (!isDeepStrictEqual(parsed[0], people[personIndex])) {
			throw new BioMarkerError(
				`Marker position ${position} does not match parsed people data`,
			)
		}
		positions.set(position, personIndex++)
		layout.push({ position, personIndex: personIndex - 1 })
	}

	if (open) {
		throw new BioMarkerError(`Missing end marker for position ${open.position}`)
	}

	assertNoPeopleOutsideMarkers(beforeMarkers.join("\n"), "before")
	const trailing = parsePeopleOutsideMarkers(afterMarkers.join("\n"), "after")
	if (!isDeepStrictEqual(trailing, people.slice(personIndex))) {
		throw new BioMarkerError(
			"People after bio markers do not match trailing parsed people data",
		)
	}
	if (personIndex + trailing.length !== people.length) {
		throw new BioMarkerError(
			"Bio markers do not account for all parsed people data",
		)
	}
	return layout
}

export function markerPositionIndices(
	source: string,
	people: readonly unknown[],
): Map<number, number> {
	return new Map(
		markerPositionLayout(source, people).map(({ position, personIndex }) => [
			position,
			personIndex ?? -1,
		]),
	)
}

function parsePeopleOutsideMarkers(
	source: string,
	location: string,
): unknown[] {
	let parsed: unknown
	try {
		parsed = yaml.load(source, { schema: yaml.JSON_SCHEMA })
	} catch {
		throw new BioMarkerError(`Invalid YAML ${location} bio markers`)
	}
	if (parsed == null) return []
	if (!Array.isArray(parsed)) {
		throw new BioMarkerError(`Invalid people data ${location} bio markers`)
	}
	return parsed
}

function assertNoPeopleOutsideMarkers(source: string, location: string): void {
	if (parsePeopleOutsideMarkers(source, location).length !== 0) {
		throw new BioMarkerError(`People are not allowed ${location} bio markers`)
	}
}
