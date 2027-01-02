/**
 * A tenant's sight of the document store, and the list of what every document is.
 *
 * What belongs to a tenant is named `<area>/<tenant>/…`, with the tenant always second.
 * A new kind of tenant data gets an area in `TENANT_AREAS`. What nobody listed here is the
 * super user's alone, so a forgotten line hides data and never shows it.
 */
import type { DocumentStore } from "./blob"
import { isSuperUser, tenantOf } from "./tenant"
import type { Viewer } from "./viewer"

/** The first part of the names of what belongs to a tenant, and what is in there. */
export const TENANT_AREAS = {
  bot: "The bots: their list, commands, state, status, signals, turns, record of trades and own trades.",
  agent:
    "The agent: keys of model providers, chats, refusals, changes and the days of Shepherd.",
  artifacts: "The reports of the library, every version of each.",
  statements:
    "The history of the account at the exchange for its statements: fills, results, payments, and what somebody entered by hand.",
  backtest: "Backtests and their answers.",
  strategies: "Results of strategies, and which ones somebody put away.",
} as const
export type TenantArea = keyof typeof TENANT_AREAS

/** Market data that every tenant may read. Jobs write it, with the store itself. */
export const SHARED_AREAS = {
  datasets: "Prices of markets that are over, for backtests.",
  news: "The calendar of news.",
  underlyings: "The official values that contracts are settled by.",
  index: "The index of each coin.",
  trust: "How far the odds of each series were trusted, night by night.",
  skill: "How the odds did against Kalshi's prices, day by day.",
} as const

/** Single documents for everybody in folders that are not, by their whole names. Only to read too. */
export const SHARED_DOCUMENTS = {
  "journal-payouts.json": "What markets paid that settled between yes and no.",
  "jobs/history.json": 'How far the days of "datasets/" have come.',
  "jobs/underlying-values.json": 'How far those of "underlyings/" have.',
} as const

/** A document that the one who asks may not touch. It says nothing about whether there is one. */
export class NotYoursError extends Error {
  override readonly name = "NotYoursError"
  constructor() {
    super("That document is not this tenant's.")
  }
}

/** Where a tenant keeps an area. Every name of a document of a tenant begins with this. */
export const tenantFolder = (area: TenantArea, viewer: Viewer): string =>
  `${area}/${tenantOf(viewer)}/`

type Act = "read" | "change"

/** Whether a tenant may do this with the documents whose names begin like this. */
function mayTouch(
  name: string,
  { act, tenant, all }: { act: Act; tenant: string; all: boolean }
): boolean {
  const [area = "", owner, ...rest] = name.split("/")
  // A folder on a disk would climb out of the tenant with these.
  if (/[\\\0]/.test(name) || name.split("/").some((part) => /^\.+$/.test(part)))
    return false
  if (Object.hasOwn(TENANT_AREAS, area))
    return owner === tenant && rest.length > 0
  if (all) return true
  if (act !== "read") return false
  return (
    Object.hasOwn(SHARED_DOCUMENTS, name) ||
    (owner !== undefined && Object.hasOwn(SHARED_AREAS, area))
  )
}

/**
 * The same store, for one tenant: its own documents, and shared market data to read. The
 * super user has everything that is no tenant's as well. Anything else throws `NotYoursError`.
 */
export function tenantDocuments(
  store: DocumentStore,
  viewer: Viewer
): DocumentStore {
  const tenant = tenantOf(viewer)
  const all = isSuperUser(viewer)
  const check = (act: Act, ...names: string[]): void => {
    for (const name of names)
      if (!mayTouch(name, { act, tenant, all })) throw new NotYoursError()
  }
  // `async`, so that what is refused rejects, as a store that breaks does.
  return {
    kind: store.kind,
    async read(name) {
      check("read", name)
      return store.read(name)
    },
    async write(name, body) {
      check("change", name)
      return store.write(name, body)
    },
    async compareAndSwap(name, body, expected) {
      check("change", name)
      return store.compareAndSwap(name, body, expected)
    },
    async list(prefix, next) {
      check("read", prefix)
      return store.list(prefix, next)
    },
    async remove(names) {
      check("change", ...names)
      return store.remove(names)
    },
  }
}
