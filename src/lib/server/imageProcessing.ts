import sharp from "sharp"

export const MAX_HEADSHOT_BYTES = 20 * 1024 * 1024
export const MAX_HEADSHOT_PIXELS = 25_000_000

export type ValidatedHeadshot = {
	buffer: Buffer
	extension: "jpg" | "heif"
	contentType: "image/jpeg" | "image/heif"
}

/** Fully decode a submitted headshot before it can reach object storage. */
export async function validateHeadshotUpload(
	file: File,
): Promise<ValidatedHeadshot> {
	if (file.size === 0) throw new Error("The image is empty")
	if (file.size > MAX_HEADSHOT_BYTES)
		throw new Error("The image must be under 20MB")

	const declaredTypes = new Set([
		"image/jpeg",
		"image/jpg",
		"image/heif",
		"image/heic",
	])
	if (!declaredTypes.has(file.type.toLowerCase()))
		throw new Error("The image must be JPEG or HEIF")

	const buffer = Buffer.from(await file.arrayBuffer())
	try {
		const image = sharp(buffer, {
			limitInputPixels: MAX_HEADSHOT_PIXELS,
			failOn: "warning",
		})
		const metadata = await image.metadata()
		const format = metadata.format
		if (format !== "jpeg" && format !== "heif")
			throw new Error("The image must be JPEG or HEIF")
		if (
			(format === "jpeg" &&
				!["image/jpeg", "image/jpg"].includes(file.type.toLowerCase())) ||
			(format === "heif" &&
				!["image/heif", "image/heic"].includes(file.type.toLowerCase()))
		)
			throw new Error("The image content does not match its type")
		// metadata() sniffs headers; forcing a raw decode also rejects truncated/corrupt input.
		await image.clone().raw().toBuffer()
		return format === "jpeg"
			? { buffer, extension: "jpg", contentType: "image/jpeg" }
			: { buffer, extension: "heif", contentType: "image/heif" }
	} catch (cause) {
		if (cause instanceof Error && cause.message.startsWith("The image"))
			throw cause
		throw new Error("The image is corrupt or has excessive dimensions", {
			cause,
		})
	}
}

/**
 * Process a headshot image for web display
 * - Resize to max 800x800 (fit inside, no enlargement)
 * - Convert to progressive JPEG with quality 80
 */
export async function processHeadshotImage(
	imageBuffer: Buffer,
): Promise<Buffer> {
	return sharp(imageBuffer)
		.resize(800, 800, {
			fit: "inside",
			withoutEnlargement: true,
		})
		.jpeg({
			quality: 80,
			progressive: true,
		})
		.toBuffer()
}

/**
 * Helper to convert a name to kebab-case for filenames
 */
export function toKebabCase(str: string): string {
	return str
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/gi, "-")
		.replace(/^-+|-+$/g, "")
}

/**
 * Generate the optimized image filename for B2 storage
 */
export function getOptimizedImagePath(
	season: number,
	firstName: string,
	lastName: string,
): string {
	const kebabName = toKebabCase(`${firstName} ${lastName}`)
	return `optimized/${season}/${kebabName}.jpg`
}
