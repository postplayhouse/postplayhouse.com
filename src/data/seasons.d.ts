import type { KitConfig } from "@sveltejs/kit"

export const season: number
export const allYears: [number, ...number[]]
export const entries: Exclude<KitConfig["prerender"], undefined>["entries"]
