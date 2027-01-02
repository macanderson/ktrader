/**
 * The one way from a signed-in user to data. Whoever answers a request opens it here and
 * hands the parts on, and never takes `getDb`, `getDocuments` or `environmentVault` itself:
 * `scripts/check-tenants.mjs` fails on a file that does.
 *
 * Jobs, the bot and the recorder work for the system and for nobody who is signed in. They
 * open the stores themselves and say so in that script's list.
 */
import { type DocumentStore, getDocuments } from "./blob"
import { type Db, getDb } from "./client"
import { tenantDb } from "./tenant-db"
import { tenantDocuments } from "./tenant-documents"
import type { Viewer } from "./viewer"

export interface TenantStorage {
  readonly viewer: Viewer
  /** The tenant's own documents, and shared market data to read. */
  readonly store: DocumentStore
  /** The tenant's own rows. Null when no database is connected. Connects when it is called, not before. */
  openDb(): Promise<Db | null>
}

/** Throws when there is no tenant. `stores` is for tests. */
export function tenantStorage(
  viewer: Viewer,
  stores: { store?: DocumentStore; openDb?: () => Promise<Db | null> } = {}
): TenantStorage {
  const openDb = stores.openDb ?? getDb
  return {
    viewer,
    store: tenantDocuments(stores.store ?? getDocuments(), viewer),
    async openDb() {
      const db = await openDb()
      return db && tenantDb(db, viewer)
    },
  }
}
