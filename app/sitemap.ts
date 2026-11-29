import type { MetadataRoute } from 'next'
import { getPublishedAttorneys } from '@/features/storefront/lib/attorneys'
import { getConsultationCatalog } from '@/features/storefront/lib/consultation-data'
import { siteOrigin } from '@/features/storefront/lib/site-origin'
import { getStorefrontSettings } from '@/features/storefront/lib/storefront-settings'

/** The public pages only: fixed pages, then each published practice area and attorney. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = await siteOrigin()
  const settings = await getStorefrontSettings()
  const paths = ['/', '/practice-areas', '/attorneys', '/about', '/contact', '/privacy', '/disclaimer', '/accessibility']
  if (settings.publication.mode !== 'closed') {
    const [catalog, attorneys] = await Promise.all([getConsultationCatalog().catch(() => null), getPublishedAttorneys(true).catch(() => null)])
    if (catalog?.status === 'ok') for (const service of catalog.data.services) if (service.publicSlug) paths.push(`/practice-areas/${encodeURIComponent(service.publicSlug)}`)
    for (const person of attorneys ?? []) if (person.slug) paths.push(`/attorneys/${encodeURIComponent(person.slug)}`)
  }
  return paths.map((path) => ({ url: `${origin}${path}` }))
}
