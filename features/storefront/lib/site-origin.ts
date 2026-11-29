import { headers } from 'next/headers'

/** The site's own public address: the configured origin, else the address this request came to. */
export async function siteOrigin(): Promise<string> {
  for (const value of [process.env.APP_ORIGIN, process.env.NEXT_PUBLIC_APP_URL, process.env.NEXT_PUBLIC_SITE_URL]) {
    try { if (value) return new URL(value).origin } catch { /* try the next one */ }
  }
  const list = await headers()
  const host = (list.get('x-forwarded-host') || list.get('host') || 'localhost').split(',')[0].trim()
  const scheme = (list.get('x-forwarded-proto') || 'https').split(',')[0].trim()
  return `${scheme}://${host}`
}
