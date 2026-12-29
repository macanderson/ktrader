/** What the settings and their server say to each other. At home on both sides. */
import type { OwnerRefusal } from "../owner/lock"
import type { SettingKey, Settings } from "./values"

export const SETTINGS_API = "/api/settings"

/** What the account holds. */
export interface AccountReading {
  /** Whose settings these are. */
  account: string
  /** `none` when no database is connected: every choice then stays in the browser. */
  storage: "account" | "none"
  /** What was saved. A setting that was never saved is missing. */
  values: Partial<Settings>
  /** What this person's plan does not include. These keep their defaults. */
  locked: SettingKey[]
}

/** What a change looks like: only what changes, by name. */
export interface SaveRequest {
  /** Whose settings the page shows. A page that was loaded for somebody else is refused. */
  account?: string
  values: Partial<Settings>
}

export interface SettingsRefusal {
  reason:
    | OwnerRefusal["reason"]
    | "bad_request"
    | "not_allowed"
    | "other_site"
    | "other_account"
    | "no_database"
    | "unreachable"
  /** A whole sentence for the page. */
  error: string
}
