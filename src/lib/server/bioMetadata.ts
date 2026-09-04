import data from "$data/_yaml"
import type { BioGroup } from "$lib/bios"
import {
	getPeopleYamlSource,
	markerPositionIndices,
} from "$lib/server/bioMarkerPositions"

export function checkedInGroups(season: number, position: number): BioGroup[] {
	const people = data.people[String(season) as keyof typeof data.people]
	const source = getPeopleYamlSource(String(season))
	if (!people || !source) return []

	const index = markerPositionIndices(source, people).get(position)
	return index === undefined || index < 0 ? [] : (people[index]?.groups ?? [])
}
