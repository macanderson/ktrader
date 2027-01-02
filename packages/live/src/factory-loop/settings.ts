/**
 * What the loop of the factory is told, and what it last said of itself. Both are documents, so that the health check
 * needs no database. Everything else that the loop knows is in the ledger (`@ktrader/db/factory-ledger`).
 */
import type { LoopWish } from "@ktrader/core/factory/loop"
import { jsonDocument, updateDocument } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import {
  isBoolean,
  isCount,
  isId,
  isMoment,
  isText,
  listOf,
  orNull,
  shape,
} from "@ktrader/db/check"

const LIMITS = ["dayCost", "monthCost", "dayUsage", "monthUsage"] as const

export interface FactorySettings extends LoopWish {
  /** Since when it has been on, or off. */
  sinceTs: number
  changedTs: number
  changedBy: string
}

/** Until somebody says otherwise it is off. No limit is set, and that means that there is none. */
export const FIRST_SETTINGS: FactorySettings = {
  ...{ isOn: false, workers: 0, sinceTs: 0, changedTs: 0, changedBy: "nobody" },
  budget: { dayCost: null, monthCost: null, dayUsage: null, monthUsage: null },
}

const isSettings = shape<FactorySettings>({
  isOn: isBoolean,
  workers: isCount,
  budget: shape<LoopWish["budget"]>({
    dayCost: orNull(isCount),
    monthCost: orNull(isCount),
    dayUsage: orNull(isCount),
    monthUsage: orNull(isCount),
  }),
  sinceTs: isMoment,
  changedTs: isMoment,
  changedBy: isId,
})

export const factorySettings = jsonDocument<FactorySettings>(
  "factory/settings.json",
  (saved) => (isSettings(saved) ? saved : null)
)

/** Throws for a document that cannot be read: a limit that was set must never be lost in silence. */
export async function readFactorySettings(
  store: DocumentStore
): Promise<FactorySettings> {
  const { value, etag } = await factorySettings.load(store)
  if (value === null && etag !== null)
    throw new Error(
      "factory/settings.json cannot be read, so nobody knows what the factory may spend. Give every setting again with factory_set."
    )
  return value ?? FIRST_SETTINGS
}

export type SettingsWish = Partial<Pick<LoopWish, "isOn" | "workers">> & {
  budget?: Partial<LoopWish["budget"]>
}

/** Why a change of a part is refused when the document is damaged. */
export const GIVE_ALL =
  "factory/settings.json cannot be read, so nothing of it can stay. Give every setting: isOn, workers and the four limits."
export const isWhole = ({
  isOn,
  workers,
  budget = {},
}: SettingsWish): boolean =>
  ![isOn, workers, ...LIMITS.map((name) => budget[name])].includes(undefined)

/** What is left out stays as it is. */
export const settingsAfter = (
  before: FactorySettings,
  { isOn = before.isOn, workers = before.workers, budget }: SettingsWish,
  by: string,
  now: number
): FactorySettings => ({
  ...{ isOn, workers, budget: { ...before.budget, ...budget } },
  sinceTs: isOn === before.isOn ? before.sinceTs : now,
  ...{ changedTs: now, changedBy: by },
})

export const changeFactorySettings = (
  store: DocumentStore,
  wish: SettingsWish,
  by: string,
  now: number
): Promise<void> =>
  updateDocument(store, factorySettings, (saved, isDamaged) => {
    if (isDamaged && !isWhole(wish)) throw new Error(GIVE_ALL)
    return settingsAfter(saved ?? FIRST_SETTINGS, wish, by, now)
  })

/** What the last run found wrong with the factory as a whole. */
export interface FactoryStatus {
  ts: number
  problems: string[]
}
const isStatus = shape<FactoryStatus>({
  ts: isMoment,
  problems: listOf(isText),
})

export const factoryStatus = jsonDocument<FactoryStatus>(
  "factory/status.json",
  (saved) => (isStatus(saved) ? saved : null)
)

/** For the health check. Nothing is wrong with a factory that is switched off. */
export async function factoryProblems(store: DocumentStore): Promise<string[]> {
  const [settings, status] = await Promise.all([
    factorySettings.load(store),
    factoryStatus.load(store),
  ])
  if (settings.value === null)
    return settings.etag === null
      ? []
      : [
          "The settings of the factory cannot be read. Give every one again with factory_set.",
        ]
  return settings.value.isOn ? (status.value?.problems ?? []) : []
}
