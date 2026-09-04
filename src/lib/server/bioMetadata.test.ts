import { afterEach, describe, expect, it, vi } from "vitest"
import { checkedInGroups } from "./bioMetadata"
import * as markers from "./bioMarkerPositions"

afterEach(() => vi.restoreAllMocks())

describe("checkedInGroups", () => {
	it("uses marker position for the reordered 2027 YAML", () => {
		// Position 1 is Em (the third parsed record), while position 3 is Don.
		expect(checkedInGroups(2027, 1)).toEqual(["staff"])
		expect(checkedInGroups(2027, 3)).toEqual([])
	})

	it("propagates malformed marker structure errors", () => {
		vi.spyOn(markers, "markerPositionIndices").mockImplementation(() => {
			throw new markers.BioMarkerError("Malformed bio marker")
		})
		expect(() => checkedInGroups(2027, 1)).toThrow("Malformed bio marker")
	})
})
