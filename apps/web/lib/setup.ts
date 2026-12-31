import type { MissingSetting } from "@ktrader/ui/kit/setup-notice"

/** Settings by name. Only whether one is there is ever looked at. */
type Settings = Readonly<Record<string, string | undefined>>

export type SettingId = "prices" | "journal" | "storage" | "jobs"

interface Setting extends MissingSetting {
  id: SettingId
  /** Each group is one way to switch it on; every name in the group is needed. */
  either: string[][]
}

const setting = (
  id: SettingId,
  title: string,
  adds: string,
  either: string[][]
): Setting => ({ id, title, adds, either, variables: either[0] ?? [] })

const SETTINGS: Setting[] = [
  setting(
    "prices",
    "Live prices",
    "Prices and trades the moment they happen. Without a key, ktrader asks Kalshi every few seconds.",
    [["KALSHI_API_KEY_ID", "KALSHI_PRIVATE_KEY"]]
  ),
  setting(
    "journal",
    "Permanent journal",
    "Keeps every prediction with its result, your saved rules and what the bot did.",
    [["DATABASE_URL"]]
  ),
  setting(
    "storage",
    "File storage",
    "Remembers what ktrader has learned, holds the data for backtests and passes your commands to the bot.",
    [
      ["BLOB_STORE_ID"],
      ["BLOB_READ_WRITE_TOKEN"],
      ["DOCUMENTS_BUCKET", "AWS_REGION"],
    ]
  ),
  setting(
    "jobs",
    "Scheduled jobs",
    "Writes down a prediction every minute and checks the results, also while nobody is looking.",
    [["CRON_SECRET"]]
  ),
]

/** What is switched off in this deployment. Takes names, never passes a value on. */
export function missingSettings(
  settings: Settings,
  only?: readonly SettingId[]
): MissingSetting[] {
  return SETTINGS.filter(
    ({ id, either }) =>
      (!only || only.includes(id)) &&
      !either.some((names) => names.every((name) => settings[name]?.trim()))
  ).map(({ id, title, adds, variables }) => ({ id, title, adds, variables }))
}
