/**
 * The settings that follow the person: what their account holds, and one change
 * to it. Which settings there are, what each accepts and what it needs is in
 * `lib/settings/registry.ts`. Nothing here knows any of them by name, but the two that
 * the watch goes by: it reads them from a document, which has to follow at once.
 */
import {
  FALSE_ALARMS_KEY,
  TELLS_DOUBT_KEY,
  watchChoiceOf,
} from "@ktrader/core/watch/false-alarms"
import type { Db, DocumentStore, Viewer } from "@ktrader/db"
import { readSettings, saveSetting } from "@ktrader/db"
import { saveWatchChoice } from "@ktrader/live/watch-state"

import { lockedSettings, mayUse } from "../../../lib/settings/access"
import type { AccountReading, SettingsRefusal } from "../../../lib/settings/api"
import { isValid } from "../../../lib/settings/fields"
import {
  ACCOUNT_KEYS,
  fieldsIn,
  findSetting,
  validSettings,
} from "../../../lib/settings/values"
import { accountOf } from "../../../server/http"
import { logError, logRefusal } from "../../../server/log"

export interface SettingsTools {
  viewer: Viewer
  store: DocumentStore
  /** Null when no database is connected. */
  openDb(): Promise<Db | null>
  now(): number
}

export type Answer =
  | { ok: true; value: AccountReading }
  | { ok: false; status: number; refusal: SettingsRefusal }

const refuse = (
  status: number,
  reason: SettingsRefusal["reason"],
  error: string
): Answer => ({ ok: false, status, refusal: { reason, error } })

/** What the account holds. A setting that this person's plan does not include is left out. */
export async function readAccount({
  viewer,
  openDb,
}: Pick<SettingsTools, "viewer" | "openDb">): Promise<Answer> {
  const locked = lockedSettings(viewer)
  const db = await openDb()
  const account = viewer.userId
  if (!db)
    return { ok: true, value: { account, storage: "none", values: {}, locked } }
  const saved = await readSettings(db, viewer)
  // Something else may keep rows here, and an older version may have saved what is no longer valid.
  const values = validSettings(
    Object.fromEntries(
      ACCOUNT_KEYS.filter((key) => !locked.includes(key)).map((key) => [
        key,
        saved[key],
      ])
    )
  )
  return { ok: true, value: { account, storage: "account", values, locked } }
}

/**
 * Saves `{ "account": "...", "values": { ... } }`. Everything is checked before
 * anything is written. The account is the one the page was loaded for: when
 * somebody else has signed in since, it is not theirs to change.
 */
export async function saveAccount(
  tools: SettingsTools,
  body: unknown
): Promise<Answer> {
  const { account } = fieldsIn(body)
  if (account !== undefined && account !== tools.viewer.userId)
    return refuse(
      409,
      "other_account",
      "Somebody else has signed in to ktrader in this browser. Load this page again to see their settings."
    )
  const asked = Object.entries(fieldsIn(fieldsIn(body).values))
  if (asked.length === 0)
    return refuse(400, "bad_request", "There is nothing to save.")
  const known: [key: string, value: unknown][] = []
  for (const [key, given] of asked) {
    const field = findSetting(key)
    if (!field)
      return refuse(400, "bad_request", "There is no setting with that name.")
    if (field.scope !== "account")
      return refuse(
        400,
        "bad_request",
        `${field.label} stays in the browser and is not saved in an account.`
      )
    if (!mayUse(tools.viewer, field)) {
      // The route asks for `signed_in` only, so the line of this refusal is written here.
      logRefusal("not_allowed", accountOf(tools.viewer))
      return refuse(
        403,
        "not_allowed",
        `Your plan does not include ${field.label}.`
      )
    }
    if (!isValid(field, given))
      return refuse(
        400,
        "bad_request",
        `${field.label} cannot have that value.`
      )
    known.push([key, given])
  }
  const db = await tools.openDb()
  if (!db)
    return refuse(
      503,
      "no_database",
      "No database is connected, so nothing can be saved in an account."
    )
  const now = tools.now()
  for (const [key, value] of known)
    await saveSetting(db, tools.viewer, key, value, now)
  if (
    known.some(([key]) => key === FALSE_ALARMS_KEY || key === TELLS_DOUBT_KEY)
  )
    await tellWatch(tools, db)
  return readAccount({ ...tools, openDb: () => Promise.resolve(db) })
}

/** Has the watch go by what is saved now. The watch is the super user's, and so are its settings: they need `system`. */
async function tellWatch(
  { store, viewer, now }: SettingsTools,
  db: Db
): Promise<void> {
  try {
    await saveWatchChoice(
      store,
      watchChoiceOf(await readSettings(db, viewer)),
      now()
    )
  } catch (error) {
    // It is saved all the same, and the watch job reads it there with the next round of a bot.
    logError("telling the watch of a new setting", error)
  }
}
