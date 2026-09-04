import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ApprovedBio } from "$lib/server/blobs"
const storage = vi.hoisted(() => ({ getApprovedBiosAtPositions: vi.fn() }))
vi.mock("$lib/server/blobs", () => ({
	getApprovedBiosAtPositions: storage.getApprovedBiosAtPositions,
}))
import { GET, _mergeBiosWithYaml } from "./+server"
import { toPerson } from "$models/Person"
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

describe("current people API", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.spyOn(console, "error").mockImplementation(() => undefined)
	})

	it("strongly checks every marker and caches confirmed YAML-only data", async () => {
		storage.getApprovedBiosAtPositions.mockResolvedValue([])
		const response = await GET({ params: { year: "2027" } } as Parameters<
			typeof GET
		>[0])
		expect(response.status).toBe(200)
		expect(response.headers.get("cache-tag")).toContain("bios")
		expect(response.headers.get("x-people-api-health")).toBe(
			"approved-storage-v1",
		)
		const positions = storage.getApprovedBiosAtPositions.mock.calls[0][1]
		expect(positions.length).toBeGreaterThan(1)
		expect(new Set(positions).size).toBe(positions.length)
	})

	it("returns a non-cacheable 503 when a point read fails", async () => {
		storage.getApprovedBiosAtPositions.mockRejectedValue(
			new Error("unavailable"),
		)
		const response = await GET({ params: { year: "2027" } } as Parameters<
			typeof GET
		>[0])
		expect(response.status).toBe(503)
		expect(response.headers.get("cache-control")).toBe("private, no-store")
		expect(response.headers.has("cache-tag")).toBe(false)
		expect(response.headers.get("netlify-cdn-cache-control")).toBe("no-store")
		expect(response.headers.has("x-people-api-health")).toBe(false)
	})

	it("rejects an approval outside the authoritative markers without cache headers", async () => {
		storage.getApprovedBiosAtPositions.mockResolvedValue([
			{ ...approved, position: 999 },
		])
		const response = await GET({ params: { year: "2027" } } as Parameters<
			typeof GET
		>[0])
		expect(response.status).toBe(500)
		expect(response.headers.get("cache-control")).toBe("private, no-store")
		expect(response.headers.get("netlify-cdn-cache-control")).toBe("no-store")
		expect(response.headers.has("cache-tag")).toBe(false)
		expect(response.headers.has("x-people-api-health")).toBe(false)
	})

	it("returns approved fields with the health contract and CDN cache headers", async () => {
		storage.getApprovedBiosAtPositions.mockImplementation(
			async (_year: number, positions: number[]) => [
				{ ...approved, position: positions[0], firstName: "Approved Ada" },
			],
		)
		const response = await GET({ params: { year: "2027" } } as Parameters<
			typeof GET
		>[0])
		const body = await response.json()
		expect(response.status).toBe(200)
		expect(response.headers.get("x-people-api-health")).toBe(
			"approved-storage-v1",
		)
		expect(response.headers.get("cache-tag")).toBe("people-2027,bios")
		expect(response.headers.get("netlify-cdn-cache-control")).toContain(
			"public",
		)
		expect(body.people).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					first_name: "Approved Ada",
					bio: "Reviewed bio",
				}),
			]),
		)
	})
})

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
			2027,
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
			2027,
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
			2027,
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
			image_file: "/api/people/2027/headshots/ada.jpg",
			program_bio: "Program bio",
			bio_approved: true,
		})
		expect(toPerson(inserted[1]).image).toBe(
			"/api/people/2027/headshots/ada.jpg",
		)
	})

	it("uses the live season for a returning person's headshot without changing imageYear", () => {
		const source = `# start __1__\n- first_name: Original\n  last_name: Person\n  image_year: 2027\n  image_file: checked-in.jpg\n# end __1__\n`
		const original = yaml.load(source, {
			schema: yaml.JSON_SCHEMA,
		}) as YamlPerson[]
		expect(toPerson(original[0]).image).toBe(
			"/images/people/2027/checked-in.jpg",
		)
		const [merged] = _mergeBiosWithYaml(
			original,
			[
				{
					...approved,
					imageYear: 2026,
					optimizedImageUrl: "optimized/2027/ada.jpg",
				},
			],
			source,
			2027,
		)
		expect(merged.image_year).toBe(2026)
		expect(toPerson(merged).image).toBe("/api/people/2027/headshots/ada.jpg")
	})

	it.each([
		"optimized/2027/../secret.jpg",
		"optimized/2026/ada.jpg",
		"https://example.com/a.jpg",
	])("does not expose malformed optimized key %s", (optimizedImageUrl) => {
		const [merged] = _mergeBiosWithYaml(
			[{ first_name: "Original", last_name: "Person" }],
			[{ ...approved, optimizedImageUrl }],
			`# start __1__\n- first_name: Original\n  last_name: Person\n# end __1__\n`,
			2027,
		)
		expect(merged.image_file).toBeUndefined()
		expect(toPerson(merged).image).toBe("/images/people/2027/ada-lovelace.jpg")
	})

	it("retains an occupied marker's checked-in image for an invalid optimized key", () => {
		const [merged] = _mergeBiosWithYaml(
			[
				{
					first_name: "Original",
					last_name: "Person",
					image_year: 2026,
					image_file: "checked-in.jpg",
				},
			],
			[{ ...approved, imageYear: 2026, optimizedImageUrl: "bad/key.jpg" }],
			`# start __1__\n- first_name: Original\n  last_name: Person\n  image_year: 2026\n  image_file: checked-in.jpg\n# end __1__\n`,
			2027,
		)
		expect(toPerson(merged).image).toBe("/images/people/2026/checked-in.jpg")
	})

	it("rejects an approved position absent from markers", () => {
		expect(() =>
			_mergeBiosWithYaml(
				reorderedPeople,
				[{ ...approved, position: 99 }],
				reorderedSource,
				2027,
			),
		).toThrow("No bio marker exists for approved position 99")
	})

	it("rejects duplicate approved positions", () => {
		expect(() =>
			_mergeBiosWithYaml(
				reorderedPeople,
				[approved, approved],
				reorderedSource,
				2027,
			),
		).toThrow("Multiple approved bios exist for position 1")
	})

	it("rejects a trailing parsed record without matching source data", () => {
		expect(() =>
			_mergeBiosWithYaml(
				[...reorderedPeople, { first_name: "Unmarked", last_name: "Person" }],
				[],
				reorderedSource,
				2027,
			),
		).toThrow("do not match trailing parsed people data")
	})

	it("refuses to overlay when marker blocks and parsed people diverge", () => {
		expect(() =>
			_mergeBiosWithYaml(
				[...reorderedPeople].reverse(),
				[approved],
				reorderedSource,
				2027,
			),
		).toThrow("does not match parsed people data")
	})
})
