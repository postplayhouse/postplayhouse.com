export const season = 2027

const firstWebsiteSeason = 2015
export const allYears = /** @type {[number, ...number[]]} */ (
	Array.from(
		{ length: season - firstWebsiteSeason + 1 },
		(_, index) => firstWebsiteSeason + index,
	)
)

const yearsWithCalendars = allYears.filter((y) => y >= 2020)

/** @type {Exclude<import("@sveltejs/kit").KitConfig["prerender"], undefined>["entries"]} */
export const entries = [
	"*",
	...allYears.map((y) => /** @type {const} */ (`/productions/${y}`)),
	...allYears
		.filter((y) => y !== season)
		.map((y) => /** @type {const} */ (`/who/${y}`)),
	...yearsWithCalendars.map((y) => /** @type {const} */ (`/calendar/${y}`)),
]
