import { describe, expect, it } from "vitest"
import type { ApprovedBio } from "$lib/server/blobs"
import { _mergeBiosWithYaml } from "./+server"
import yaml from "js-yaml"

const reorderedSource = `# start __3__
- last_name: Denton
  first_name: Don
  groups:
    - crew
# end __3__
# start __2__
# end __2__
# start __1__
- last_name: Laudeman
  first_name: Em
  groups:
    - staff
# end __1__
# start __4__
# end __4__
`
const reorderedPeople = yaml.load(reorderedSource, {
	schema: yaml.JSON_SCHEMA,
}) as YamlPerson[]

const approved: ApprovedBio = {
	position: 1,
	firstName: "Ada",
	lastName: "Lovelace",
	location: "London",
	email: "ada@example.com",
	bio: "Reviewed bio",
	originalImageUrl: "original.jpg",
	imageYear: 2027,
	submittedAt: "2026-09-04T00:00:00.000Z",
}

describe("approved bio overlay", () => {
	it.each([
		[undefined, ["staff"]],
		[[], []],
		[
			["cast", "crew"],
			["cast", "crew"],
		],
	] as const)("overlays groups %j as %j", (groups, expected) => {
		const yamlPerson = {
			first_name: "Original",
			last_name: "Person",
			groups: ["staff" as const],
		}
		const result = _mergeBiosWithYaml(
			[yamlPerson],
			[
				{
					...approved,
					...(groups === undefined ? {} : { groups: [...groups] }),
				},
			],
			`# start __1__\n- first_name: Original\n  last_name: Person\n  groups:\n    - staff\n# end __1__\n`,
		)
		expect(result[0].groups).toEqual(expected)
	})

	it("targets reordered marker IDs while retaining occupied source order", () => {
		const result = _mergeBiosWithYaml(
			reorderedPeople,
			[
				{ ...approved, position: 1, firstName: "Approved Em" },
				{ ...approved, position: 3, firstName: "Approved Don" },
			],
			reorderedSource,
		)

		expect(result.map((person) => person.first_name)).toEqual([
			"Approved Don",
			"Approved Em",
		])
	})

	it("inserts an approved empty marker in marker order with full field semantics", () => {
		const inserted = _mergeBiosWithYaml(
			reorderedPeople,
			[
				{
					...approved,
					position: 2,
					groups: [],
					optimizedImageUrl: "optimized/2027/ada.jpg",
					programBio: "Program bio",
					staffPositions: ["Director"],
					productionPositions: { Grease: ["Director"] },
					roles: { Grease: ["Sandy"] },
				},
			],
			reorderedSource,
		)

		expect(inserted.map((person) => person.first_name)).toEqual([
			"Don",
			"Ada",
			"Em",
		])
		expect(inserted[1]).toMatchObject({
			first_name: "Ada",
			last_name: "Lovelace",
			groups: [],
			image_year: 2027,
			image_file: "optimized/2027/ada.jpg",
			program_bio: "Program bio",
			bio_approved: true,
		})
	})

	it("rejects an approved position absent from markers", () => {
		expect(() =>
			_mergeBiosWithYaml(
				reorderedPeople,
				[{ ...approved, position: 99 }],
				reorderedSource,
			),
		).toThrow("No bio marker exists for approved position 99")
	})

	it("rejects duplicate approved positions", () => {
		expect(() =>
			_mergeBiosWithYaml(
				reorderedPeople,
				[approved, approved],
				reorderedSource,
			),
		).toThrow("Multiple approved bios exist for position 1")
	})

	it("rejects a trailing parsed record without matching source data", () => {
		expect(() =>
			_mergeBiosWithYaml(
				[...reorderedPeople, { first_name: "Unmarked", last_name: "Person" }],
				[],
				reorderedSource,
			),
		).toThrow("do not match trailing parsed people data")
	})

	it("refuses to overlay when marker blocks and parsed people diverge", () => {
		expect(() =>
			_mergeBiosWithYaml(
				[...reorderedPeople].reverse(),
				[approved],
				reorderedSource,
			),
		).toThrow("does not match parsed people data")
	})
})
