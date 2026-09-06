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
const MAX_CAS_ATTEMPTS = 10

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
	originalCleanupKeys: z.array(z.string()).optional(),
	approvedFromRevision: z.string().optional(),
	rejectedRevision: z.string().optional(),
	rejectionReceipt: z
		.strictObject({
			revision: z.string(),
			cleanupKey: z.string().optional(),
			position: z.number(),
			firstName: z.string(),
			lastName: z.string(),
			email: z.string(),
			adminPosition: z.number(),
			reason: z.string().optional(),
			notified: z.boolean().default(false),
		})
		.optional(),
})
type BioState = z.infer<typeof stateSchema>

function ownedOriginalKey(season: number, value: string): string | undefined {
	const prefix = `originals/${season}/`
	const name = value.startsWith(prefix) ? value.slice(prefix.length) : ""
	return /^[A-Za-z0-9_-]+\.(?:avif|gif|heif|jpeg|jpg|png|webp)$/i.test(name)
		? `${prefix}${name}`
		: undefined
}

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
): Promise<string[]> {
	const validatedBio = pendingBioSchema.parse(bio)
	const store = getBiosStore()
	for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
		const current = await ensureState(season, validatedBio.position)
		const state = current?.state ?? {}
		const displacedKey = state.pending
			? ownedOriginalKey(season, state.pending.originalImageUrl)
			: undefined
		const cleanupKeys = [...(state.originalCleanupKeys ?? [])]
		if (
			displacedKey &&
			displacedKey !== validatedBio.originalImageUrl &&
			displacedKey !== state.approved?.originalImageUrl &&
			!cleanupKeys.includes(displacedKey)
		)
			cleanupKeys.push(displacedKey)
		const next = {
			...state,
			pending: validatedBio,
			...(cleanupKeys.length ? { originalCleanupKeys: cleanupKeys } : {}),
		}
		const result = await store.setJSON(
			stateKey(season, validatedBio.position),
			next,
			current ? { onlyIfMatch: current.revision } : { onlyIfNew: true },
		)
		if (result.modified) return cleanupKeys
	}
	throw new Error("Could not save pending bio after repeated conflicts")
}

export async function getOriginalCleanupKeys(
	season: number,
	position: number,
): Promise<string[]> {
	return [...((await ensureState(season, position))?.state.originalCleanupKeys ?? [])]
}

export async function isOriginalImageReferenced(
	season: number,
	position: number,
	key: string,
): Promise<boolean> {
	const state = (await ensureState(season, position))?.state
	return (
		state?.pending?.originalImageUrl === key ||
		state?.approved?.originalImageUrl === key
	)
}

export async function completeOriginalCleanup(
	season: number,
	position: number,
	key: string,
): Promise<boolean> {
	const store = getBiosStore()
	for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
		const current = await ensureState(season, position)
		if (!current?.state.originalCleanupKeys?.includes(key)) return true
		if (
			current.state.pending?.originalImageUrl === key ||
			current.state.approved?.originalImageUrl === key
		)
			return false
		const remaining = current.state.originalCleanupKeys.filter(
			(value) => value !== key,
		)
		const { originalCleanupKeys: _cleanup, ...rest } = current.state
		const result = await store.setJSON(
			stateKey(season, position),
			remaining.length ? { ...rest, originalCleanupKeys: remaining } : rest,
			{ onlyIfMatch: current.revision },
		)
		if (result.modified) return true
	}
	throw new Error("Could not finalize original image cleanup after conflicts")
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
	adminPosition: number,
	reason?: string,
): Promise<
	| {
			status: "applied" | "already-applied"
			receipt: NonNullable<BioState["rejectionReceipt"]>
	  }
	| { status: "finalized" }
	| null
> {
	const store = getBiosStore()
	const current = await ensureState(season, position)
	if (!current) return null
	if (current.state.rejectionReceipt?.revision === revision)
		return {
			status: "already-applied",
			receipt: current.state.rejectionReceipt,
		}
	if (current.state.rejectedRevision === revision)
		return { status: "finalized" }
	if (current.revision !== revision || !current.state.pending) return null
	// One durable receipt owns the cleanup/notification workflow. A newer pending
	// bio must remain reviewable until that older workflow is finalized.
	if (current.state.rejectionReceipt) return null
	const bio = current.state.pending
	const cleanupKey = ownedOriginalKey(season, bio.originalImageUrl)
	const receipt = {
		revision,
		...(cleanupKey ? { cleanupKey } : {}),
		position: bio.position,
		firstName: bio.firstName,
		lastName: bio.lastName,
		email: bio.email,
		adminPosition,
		...(reason?.trim() ? { reason: reason.trim() } : {}),
		notified: false,
	}
	const { pending: _pending, ...rest } = current.state
	const result = await store.setJSON(
		stateKey(season, position),
		{ ...rest, rejectedRevision: revision, rejectionReceipt: receipt },
		{ onlyIfMatch: revision },
	)
	return result.modified ? { status: "applied", receipt } : null
}

async function updateRejectionReceipt(
	season: number,
	position: number,
	revision: string,
	operation: "mark-notified" | "finalize-notified" | "finalize-after-attempt",
): Promise<boolean> {
	const store = getBiosStore()
	for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
		const current = await ensureState(season, position)
		if (!current) return false
		const receipt = current.state.rejectionReceipt
		const finalize = operation !== "mark-notified"
		if (!receipt || receipt.revision !== revision)
			return finalize && current.state.rejectedRevision === revision
		if (operation === "finalize-notified" && !receipt.notified) return false
		const { rejectionReceipt: _receipt, ...rest } = current.state
		const next = finalize
			? rest
			: { ...rest, rejectionReceipt: { ...receipt, notified: true } }
		const result = await store.setJSON(stateKey(season, position), next, {
			onlyIfMatch: current.revision,
		})
		if (result.modified) return true
	}
	throw new Error("Could not update rejection receipt after repeated conflicts")
}

export const markRejectionNotified = (
	season: number,
	position: number,
	revision: string,
) => updateRejectionReceipt(season, position, revision, "mark-notified")

export const finalizeRejection = (
	season: number,
	position: number,
	revision: string,
	notification: "notified" | "attempted",
) =>
	updateRejectionReceipt(
		season,
		position,
		revision,
		notification === "notified"
			? "finalize-notified"
			: "finalize-after-attempt",
	)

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

/** Strongly read approvals for an authoritative, caller-supplied position set. */
export async function getApprovedBiosAtPositions(
	season: number,
	positions: readonly number[],
): Promise<ApprovedBio[]> {
	const bios = await Promise.all(
		positions.map((position) => getApprovedBio(season, position)),
	)
	return bios.filter((bio): bio is ApprovedBio => bio !== null)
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
