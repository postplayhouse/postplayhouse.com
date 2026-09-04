import { getDeployStore, getStore } from "@netlify/blobs"
import { isProduction, isTest } from "$lib/server/env"
import z from "zod"
import {
	bioGroupSchema,
	editableBioSchema,
	type BioGroup,
	type EditableBio,
} from "$lib/bios"

const PENDING_BIOS_STORE = "pending-bios"

export const pendingBioSchema = z.strictObject({
	position: z.number(),
	...editableBioSchema.shape,
	originalImageUrl: z.string(),
	imageYear: z.number(),
	submittedAt: z.string(),
})

export const approvedBioSchema = z.strictObject({
	...pendingBioSchema.shape,
	optimizedImageUrl: z.string().optional(),
	approvedAt: z.string().optional(),
	approvedBy: z.string().optional(),
	groups: z.array(bioGroupSchema).optional(),
})

export type PendingBio = z.infer<typeof pendingBioSchema>
export type ApprovedBio = z.infer<typeof approvedBioSchema>
export type ReviewablePendingBio = PendingBio & { revision: string }

const pendingBioReadSchema = z
	.object({
		...pendingBioSchema.shape,
		optimizedImageUrl: z.string().optional(),
		approvedAt: z.string().optional(),
		approvedBy: z.string().optional(),
	})
	.transform(
		({
			optimizedImageUrl: _optimizedImageUrl,
			approvedAt: _approvedAt,
			approvedBy: _approvedBy,
			...pendingBio
		}) => pendingBio,
	)

const stateSchema = z.strictObject({
	approved: approvedBioSchema.optional(),
	pending: pendingBioReadSchema.optional(),
	approvedFromRevision: z.string().optional(),
	rejectedRevision: z.string().optional(),
})
type BioState = z.infer<typeof stateSchema>

function getBiosStore() {
	return isProduction() && !isTest()
		? getStore(PENDING_BIOS_STORE)
		: getDeployStore(PENDING_BIOS_STORE)
}

function pendingKey(season: number, position: number): string {
	return `${season}/pending/${position}`
}

function approvedKey(season: number, position: number): string {
	return `${season}/approved/${position}`
}

function stateKey(season: number, position: number): string {
	return `${season}/state/${position}`
}

async function readState(season: number, position: number) {
	const result = await getBiosStore().getWithMetadata(
		stateKey(season, position),
		{
			type: "json",
			consistency: "strong",
		},
	)
	if (!result?.etag) return null
	return { state: stateSchema.parse(result.data), revision: result.etag }
}

// Establishes one canonical CAS record while retaining both legacy records.
async function ensureState(season: number, position: number) {
	let current = await readState(season, position)
	if (current) return current
	const store = getBiosStore()
	const [pending, approved] = await Promise.all([
		store.get(pendingKey(season, position), {
			type: "json",
			consistency: "strong",
		}),
		store.get(approvedKey(season, position), {
			type: "json",
			consistency: "strong",
		}),
	])
	if (!pending && !approved) return null
	const state: BioState = {
		...(pending ? { pending: pendingBioReadSchema.parse(pending) } : {}),
		...(approved ? { approved: approvedBioSchema.parse(approved) } : {}),
	}
	await store.setJSON(stateKey(season, position), state, { onlyIfNew: true })
	current = await readState(season, position)
	if (!current)
		throw new Error("Canonical bio state was not visible after creation")
	return current
}

export async function savePendingBio(
	season: number,
	bio: PendingBio,
): Promise<void> {
	const validatedBio = pendingBioSchema.parse(bio)
	const store = getBiosStore()
	for (;;) {
		const current = await ensureState(season, validatedBio.position)
		const next = { ...(current?.state ?? {}), pending: validatedBio }
		const result = await store.setJSON(
			stateKey(season, validatedBio.position),
			next,
			current ? { onlyIfMatch: current.revision } : { onlyIfNew: true },
		)
		if (result.modified) return
	}
}

export async function getPendingBio(
	season: number,
	position: number,
): Promise<ReviewablePendingBio | null> {
	const current = await ensureState(season, position)
	if (!current?.state.pending) return null
	return { ...current.state.pending, revision: current.revision }
}

export async function rejectBio(
	season: number,
	position: number,
	revision: string,
): Promise<{ status: "applied"; bio: PendingBio } | null> {
	const store = getBiosStore()
	const current = await ensureState(season, position)
	if (!current) return null
	if (current.state.rejectedRevision === revision) return null
	if (current.revision !== revision || !current.state.pending) return null
	const bio = current.state.pending
	const { pending: _pending, ...rest } = current.state
	const result = await store.setJSON(
		stateKey(season, position),
		{ ...rest, rejectedRevision: revision },
		{ onlyIfMatch: revision },
	)
	return result.modified ? { status: "applied", bio } : null
}

export async function listPendingBios(
	season: number,
): Promise<ReviewablePendingBio[]> {
	const store = getBiosStore()
	const [states, legacy] = await Promise.all([
		store.list({ prefix: `${season}/state/` }),
		store.list({ prefix: `${season}/pending/` }),
	])
	const positions = discoverPositions([...states.blobs, ...legacy.blobs])
	const bios = await Promise.all(
		[...positions].map((position) => getPendingBio(season, position)),
	)
	return bios.filter((bio): bio is ReviewablePendingBio => bio !== null)
}

export async function approveBio(
	season: number,
	pendingBio: ReviewablePendingBio,
	approvedBy: string,
	optimizedImageUrl: string,
	reviewed: EditableBio,
	groups: BioGroup[],
): Promise<{ status: "applied" | "already-applied"; bio: ApprovedBio } | null> {
	const store = getBiosStore()
	const { revision, ...pending } = pendingBio
	const current = await ensureState(season, pending.position)
	if (
		current?.state.approvedFromRevision === revision &&
		current.state.approved
	)
		return { status: "already-applied", bio: current.state.approved }
	if (!current || current.revision !== revision || !current.state.pending)
		return null

	const approvedBio: ApprovedBio = {
		...pending,
		...editableBioSchema.parse(reviewed),
		approvedAt: new Date().toISOString(),
		approvedBy,
		optimizedImageUrl,
		groups,
	}

	const { pending: _pending, ...rest } = current.state
	const result = await store.setJSON(
		stateKey(season, pending.position),
		{
			...rest,
			approved: approvedBioSchema.parse(approvedBio),
			approvedFromRevision: revision,
		},
		{ onlyIfMatch: revision },
	)
	return result.modified ? { status: "applied", bio: approvedBio } : null
}

export async function getApprovedBio(
	season: number,
	position: number,
): Promise<ApprovedBio | null> {
	return (await ensureState(season, position))?.state.approved ?? null
}

/** Finds a completed retry without making stale revisions look successful. */
export async function getApprovalForRevision(
	season: number,
	position: number,
	revision: string,
): Promise<ApprovedBio | null> {
	const current = await ensureState(season, position)
	if (current?.state.pending) return null
	return current?.state.approvedFromRevision === revision
		? (current.state.approved ?? null)
		: null
}

function discoverPositions(blobs: { key: string }[]): Set<number> {
	const positions = new Set<number>()
	for (const { key } of blobs) {
		const segment = key.split("/").at(-1)
		if (!segment || !/^\d+$/.test(segment)) continue
		const position = Number(segment)
		if (Number.isSafeInteger(position) && position > 0) positions.add(position)
	}
	return positions
}

export async function listApprovedBios(season: number): Promise<ApprovedBio[]> {
	const store = getBiosStore()
	const [states, legacy] = await Promise.all([
		store.list({ prefix: `${season}/state/` }),
		store.list({ prefix: `${season}/approved/` }),
	])
	const positions = discoverPositions([...states.blobs, ...legacy.blobs])
	const bios = await Promise.all(
		[...positions].map((position) => getApprovedBio(season, position)),
	)
	return bios.filter((bio): bio is ApprovedBio => bio !== null)
}
