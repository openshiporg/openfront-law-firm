import type { MetadataRoute } from 'next'
import { siteOrigin } from '@/features/storefront/lib/site-origin'

/** Search engines may read the public site; staff, client and API pages are kept out. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const origin = await siteOrigin()
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/dashboard', '/account', '/portal', '/api', '/consultation'] }],
    sitemap: `${origin}/sitemap.xml`,
  }
}
