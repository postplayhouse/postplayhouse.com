import { readdir } from "node:fs/promises"
import { extname, join, relative } from "node:path"
import {
	hasHistoricalPerson,
	historicalPersonPicture,
} from "./historical-images"

const imageExtensions = new Set([".jpg", ".jpeg", ".png"])
const approvalCache = new Map<string, Promise<ReadonlySet<string>>>()

async function loadApprovedHeadshotIds(
	root: string,
): Promise<ReadonlySet<string>> {
	const ids: string[] = []
	async function visit(directory: string) {
		for (const entry of await readdir(directory, { withFileTypes: true })) {
			const path = join(directory, entry.name)
			if (entry.isDirectory()) await visit(path)
			else if (imageExtensions.has(extname(entry.name).toLowerCase()))
				ids.push(relative(root, path).replaceAll("\\", "/"))
		}
	}
	await visit(root)
	return new Set(ids.sort())
}

function approvalSet(root: string): Promise<ReadonlySet<string>> {
	const approved = approvalCache.get(root) ?? loadApprovedHeadshotIds(root)
	approvalCache.set(root, approved)
	return approved
}

export function clearApprovedHeadshotCache(): void {
	approvalCache.clear()
}

export async function approvedHeadshotIds(
	root = "src/images/people",
): Promise<string[]> {
	return [...(await approvalSet(root))]
}

export function approvedHistoricalHeadshot(id: string) {
	if (!/^[0-9]{4}\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) return
	if (!hasHistoricalPerson(id)) return
	return { id, picture: historicalPersonPicture(id)! }
}

const storedHeadshotPrefix = "src/images/people/"

export function publishedHistoricalHeadshotPath(storedPath: string) {
	if (!storedPath.startsWith(storedHeadshotPrefix)) return
	const approved = approvedHistoricalHeadshot(
		storedPath.slice(storedHeadshotPrefix.length),
	)
	if (!approved || storedPath !== `${storedHeadshotPrefix}${approved.id}`) return
	return `/images/people/${approved.id}`
}

export async function fetchPublishedHistoricalHeadshot(
	storedPath: string,
	fetch: typeof globalThis.fetch,
): Promise<Buffer | undefined> {
	const assetPath = publishedHistoricalHeadshotPath(storedPath)
	if (!assetPath) return
	const response = await fetch(assetPath)
	if (!response.ok) {
		throw new Error(
			`Published historical headshot returned ${response.status}`,
		)
	}
	return Buffer.from(await response.arrayBuffer())
}
