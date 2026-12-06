import { AdminMetaProvider } from '@/features/dashboard/hooks/useAdminMeta'
import { getAdminMetaAction } from '@/features/dashboard/actions'

// The data-model screens (list, item, create) read field metadata for every model while
// they render, so these routes alone are given the full metadata from the server.
export default async function ModelLayout({ children }: { children: React.ReactNode }) {
  const response = await getAdminMetaAction()
  return <AdminMetaProvider initialData={response.success ? response.data : undefined}>{children}</AdminMetaProvider>
}
