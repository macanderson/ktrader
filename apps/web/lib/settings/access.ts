/**
 * What somebody's plan includes, setting by setting. Server only. The registry
 * says what a setting needs, and `can` in `@ktrader/db` who has it. Both the
 * page and the address that saves go by this one answer.
 */
import { can } from "@ktrader/db"
import type { Viewer } from "@ktrader/db"

import { SETTING_FIELDS } from "./registry"
import type { SettingKey, SettingsField } from "./registry"

export const mayUse = (
  viewer: Viewer,
  { needs }: Pick<SettingsField, "needs">
): boolean => needs === null || can(viewer, needs)

/** The names of the fields on a page that this person's plan does not include. */
export const lockedFields = (
  viewer: Viewer,
  fields: readonly SettingsField[]
): string[] =>
  fields.filter((field) => !mayUse(viewer, field)).map(({ key }) => key)

/** The settings this person cannot change. */
export const lockedSettings = (viewer: Viewer): SettingKey[] =>
  SETTING_FIELDS.filter((field) => !mayUse(viewer, field)).map(({ key }) => key)
