/**
 * The values of the settings: the defaults, what is allowed in from outside,
 * and which of them belong to the account. All of it follows from the registry.
 */
import { readValue } from "./fields"
import { SETTING_FIELDS } from "./registry"
import type { SettingKey, Settings } from "./registry"

export type { SettingKey, Settings } from "./registry"

const FIELDS = new Map<string, (typeof SETTING_FIELDS)[number]>(
  SETTING_FIELDS.map((field) => [field.key, field])
)

/** The setting with this name. Undefined for a name that is none. */
export const findSetting = (key: string) => FIELDS.get(key)

/** Names of settings that follow the person from one browser to the next. */
export const ACCOUNT_KEYS: readonly SettingKey[] = SETTING_FIELDS.filter(
  ({ scope }) => scope === "account"
).map(({ key }) => key)

/** An object's own fields, or none for anything that is no object. */
export const fieldsIn = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/** Keeps the settings that are named and valid, as they are held today, and drops everything else. */
export function validSettings(value: unknown): Partial<Settings> {
  // Checked one by one against the registry, which is where the type comes from.
  return Object.fromEntries(
    Object.entries(fieldsIn(value)).flatMap(([key, candidate]) => {
      const field = FIELDS.get(key)
      const known = field ? readValue(field, candidate) : null
      return known === null ? [] : [[key, known]]
    })
  )
}

/** These settings and no others. */
export const pickSettings = (
  settings: Settings,
  keys: readonly SettingKey[]
): Partial<Settings> =>
  validSettings(Object.fromEntries(keys.map((key) => [key, settings[key]])))

export const DEFAULT_SETTINGS = Object.fromEntries(
  SETTING_FIELDS.map((field) => [field.key, field.default])
) as Settings
