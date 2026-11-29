import type { MetadataRoute } from 'next'
import { getStorefrontSettings, NEUTRAL_FIRM_NAME } from '@/features/storefront/lib/storefront-settings'

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const name = (await getStorefrontSettings()).firmName || NEUTRAL_FIRM_NAME
  return {
    name,
    short_name: name,
    start_url: '/',
    display: 'browser',
    background_color: '#0f1714',
    theme_color: '#0f1714',
    icons: [{ src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }, { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }],
  }
}
