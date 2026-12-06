/**
 * Get AdminMeta data - following Keystone's exact adminMetaQuery pattern
 */

'use server'

import { cache } from 'react'
import { keystoneClient, type KeystoneResponse } from '../lib/keystoneClient'
import { getGraphQLNames } from '../lib/getGqlNames'

// Cache the admin meta fetching to avoid repeated GraphQL calls
// This is per-request caching using React's cache()
const getCachedAdminMeta = cache(async (): Promise<KeystoneResponse<any>> => {
  // Exact copy of Keystone's adminMetaQuery from admin-meta-graphql.ts
  const query = `
      query KsFetchAdminMeta {
        keystone {
          adminMeta {
            lists {
              key
              itemQueryName
              listQueryName
              initialSort {
                field
                direction
              }
              path
              label
              singular
              plural
              description
              initialColumns
              initialSearchFields
              pageSize
              labelField
              isSingleton
              isHidden
              hideCreate
              hideDelete

              fields {
                path
                label
                description
                fieldMeta
                isOrderable
                isFilterable

                viewsIndex
                customViewsIndex

                search
                isNonNull
                createView {
                  fieldMode
                }
                itemView {
                  fieldMode
                  fieldPosition
                }
                listView {
                  fieldMode
                }
              }

              groups {
                label
                description
                fields {
                  path
                }
              }
            }
          }
        }
      }
    `

  const response = await keystoneClient(query)

  if (!response.success) {
    console.error('Failed to fetch admin meta:', response.error)
    return response
  }

  const adminMeta = response.data?.keystone?.adminMeta

  if (!adminMeta) {
    return {
      success: false,
      error: 'Admin meta not found in response'
    }
  }

  // Enhance all lists with gqlNames before returning
  const enhancedLists = adminMeta.lists.map((list: any) => {
    const gqlNames = getGraphQLNames(list.key, { plural: list.plural, listQueryName: list.listQueryName })

    return {
      ...list,
      gqlNames,
      graphql: {
        names: gqlNames
      }
    }
  })

  // Return enhanced admin meta
  return {
    success: true,
    data: {
      ...adminMeta,
      lists: enhancedLists
    }
  }
})

export async function getAdminMetaAction(listKey?: string): Promise<KeystoneResponse<any>> {
  try {
    // Use cached admin meta
    const response = await getCachedAdminMeta()

    if (!response.success) {
      return response
    }

    const adminMeta = response.data

    // If listKey is provided, filter to that specific list
    if (listKey) {
      const list = adminMeta.lists.find((l: any) => l.key === listKey)
      if (!list) {
        return {
          success: false,
          error: `List ${listKey} not found in admin meta`
        }
      }

      // Transform fields into a record for easier access
      const fields: Record<string, any> = {}
      list.fields.forEach((field: any) => {
        fields[field.path] = field
      })

      return {
        success: true,
        data: {
          list: {
            ...list,
            fields, // Return fields as a record
          }
        }
      }
    }

    // Return full admin meta
    return response
  } catch (error) {
    console.error("Dashboard operation failed (details redacted).")
    return {
      success: false,
      error: "Unknown error"
    }
  }
}

// The sidebar and layout need only each list's name, path and visibility. The full field
// metadata is large (every field of every model), so it is not sent with every page.
const getCachedNavMeta = cache(async (): Promise<KeystoneResponse<any>> => {
  const response = await keystoneClient(`
    query KsFetchNavMeta {
      keystone { adminMeta { lists { key path label singular plural isHidden } } }
    }
  `)
  if (!response.success) return response
  const adminMeta = response.data?.keystone?.adminMeta
  if (!adminMeta) return { success: false, error: 'Admin meta not found in response' }
  return { success: true, data: { lists: adminMeta.lists } }
})

export async function getNavMetaAction(): Promise<KeystoneResponse<any>> {
  try {
    return await getCachedNavMeta()
  } catch {
    console.error("Dashboard operation failed (details redacted).")
    return { success: false, error: "Unknown error" }
  }
}

// The data-model index shows one card per list: its name, link and item count. It does not
// need any list's fields.
const getCachedListCardMeta = cache(async (): Promise<KeystoneResponse<any>> => {
  const response = await keystoneClient(`
    query KsFetchListCardMeta {
      keystone { adminMeta { lists { key listQueryName path label singular plural isSingleton isHidden hideCreate } } }
    }
  `)
  if (!response.success) return response
  const adminMeta = response.data?.keystone?.adminMeta
  if (!adminMeta) return { success: false, error: 'Admin meta not found in response' }
  return {
    success: true,
    data: {
      lists: adminMeta.lists.map((list: any) => {
        const gqlNames = getGraphQLNames(list.key, { plural: list.plural, listQueryName: list.listQueryName })
        return { ...list, gqlNames, graphql: { names: gqlNames } }
      }),
    },
  }
})

export async function getListCardMetaAction(): Promise<KeystoneResponse<any>> {
  try {
    return await getCachedListCardMeta()
  } catch {
    console.error("Dashboard operation failed (details redacted).")
    return { success: false, error: "Unknown error" }
  }
}
