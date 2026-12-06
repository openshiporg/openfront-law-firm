import { keystoneContext } from '@/features/keystone/context'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Public attorney portraits, resized for the website and cacheable.
 *
 * The storage links the firm's uploads get are signed and change on every page
 * view, so a browser could never reuse a portrait and downloaded the full-size
 * upload each time. This address is stable for one upload (the id changes when a
 * new photo is uploaded), so it can be cached for a long time.
 * Only portraits of profiles the firm has published are served.
 */
type Photo = { body: Uint8Array<ArrayBuffer>; type: string }
const WIDTH = 800
const MAX_SOURCE_BYTES = 15_000_000
const kept = new Map<string, Photo>()
const KEEP = 60

const types: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }

async function load(id: string, extension: string): Promise<Photo | null> {
  const profile = await keystoneContext.sudo().prisma.attorneyProfile.findFirst({
    where: { photo_id: id, photo_extension: extension, isPublic: true, firm: { status: 'active' } },
    select: { id: true },
  })
  if (!profile) return null
  const url = await keystoneContext.sudo().images('my_images').getUrl(id, extension as Parameters<ReturnType<typeof keystoneContext.images>['getUrl']>[1])
  const source = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!source.ok) return null
  const original = new Uint8Array(await source.arrayBuffer())
  if (!original.byteLength || original.byteLength > MAX_SOURCE_BYTES) return null
  try {
    const sharp = (await import('sharp')).default
    const resized = await sharp(original).rotate().resize({ width: WIDTH, withoutEnlargement: true }).webp({ quality: 74 }).toBuffer()
    return { body: new Uint8Array(resized), type: 'image/webp' }
  } catch {
    // The upload is still a valid picture; serve it as it is.
    return { body: original, type: types[extension] ?? 'application/octet-stream' }
  }
}

export async function GET(_request: Request, { params }: { params: Promise<{ photo: string }> }) {
  const match = /^([A-Za-z0-9_-]{6,80})\.(jpg|jpeg|png|webp|gif)$/.exec((await params).photo)
  if (!match) return new Response('Not found', { status: 404 })
  const key = `${match[1]}.${match[2]}`
  let photo = kept.get(key) ?? null
  if (!photo) {
    try { photo = await load(match[1], match[2]) } catch { photo = null }
    if (!photo) return new Response('Not found', { status: 404 })
    if (kept.size >= KEEP) kept.delete(kept.keys().next().value as string)
    kept.set(key, photo)
  }
  return new Response(photo.body, {
    headers: {
      'content-type': photo.type,
      'content-length': String(photo.body.byteLength),
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  })
}
