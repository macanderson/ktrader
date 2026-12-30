/**
 * The settings that follow the person: what their account holds, and one change
 * to it. Which settings there are, what each accepts and what it needs is in
 * `lib/settings/registry.ts`. Nothing here knows any of them by name.
 */
import type { Db, Viewer } from "@ktrader/db"
import { readSettings, saveSetting } from "@ktrader/db"

import { lockedSettings, mayUse } from "../../../lib/settings/access"
import type { AccountReading, SettingsRefusal } from "../../../lib/settings/api"
import { readValue } from "../../../lib/settings/fields"
import {
  ACCOUNT_KEYS,
  fieldsIn,
  findSetting,
  validSettings,
} from "../../../lib/settings/values"

export interface SettingsTools {
  viewer: Viewer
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
}: SettingsTools): Promise<Answer> {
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
    if (!mayUse(tools.viewer, field))
      return refuse(
        403,
        "not_allowed",
        `Your plan does not include ${field.label}.`
      )
    const value = readValue(field, given)
    if (value === null)
      return refuse(
        400,
        "bad_request",
        `${field.label} cannot have that value.`
      )
    known.push([key, value])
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
  return readAccount({ ...tools, openDb: () => Promise.resolve(db) })
}
