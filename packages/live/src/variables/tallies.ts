/**
 * The tallies of finished days, where a bot can read them: in the document store, made by `nightly.ts`.
 *
 *   variables/settings.json                            which series and indexes, and for which registries
 *   variables/tallies/<registry>/<asset>/<day>.json    one finished UTC day. Never changed afterwards
 *   variables/status.json                              what the last run found wrong
 *
 * Tallies of another registry lie in a folder of their own. The job goes on making the days of each registry that the
 * settings name, so a bot that runs keeps its past and gets its new days when the variables change (`KeptRegistry`).
 *
 * They are sums and counts of whole hours, also of days that the lake still holds back from `author` (`HOLD_DAYS`). That
 * is decided: `packages/core/src/variables/README.md`, "Decisions". No study reads them for such a day.
 */
import { createHash } from "node:crypto"

import { DAY_MS, dayOf } from "@ktrader/core/variables/past"
import type { DayTally } from "@ktrader/core/variables/past"
import { columnOf, createRegistry } from "@ktrader/core/variables/registry"
import type { Registry } from "@ktrader/core/variables/registry"
import type { VariableSettings } from "@ktrader/core/variables/settings"
import { jsonDocument } from "@ktrader/db"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import {
  type Check,
  isCount,
  isId,
  isInteger,
  isMoment,
  isNumber,
  isText,
  listOf,
  oneOf,
  recordOf,
  shape,
} from "@ktrader/db/check"

/** A UTC day, as "2030-01-31". */
const isDay: Check<string> = (value): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\d$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  nameOfDay(Date.parse(value) / DAY_MS) === value

export const nameOfDay = (day: number): string =>
  new Date(day * DAY_MS).toISOString().slice(0, 10)
export const dayNamed = (name: string): number => dayOf(Date.parse(name))

export interface TalliedAsset {
  /** A series, or the id of an index. */
  asset: string
  of: "market" | "index"
  /** The first day. The lake needs the last hour of the day before it, too, and its minute bars as far back as they are read. */
  since: string
  /** Days that get no tally: the series had no market, or the lake will never have the day whole. */
  skip: string[]
}

/** Which variables the days are counted for. A bot that runs has one of them for as long as it runs. */
export interface KeptRegistry {
  /** `Registry.id` at the moment it was added. When today's code gives another one, it cannot make these tallies. */
  id: string
  variables: VariableSettings
  /** The columns that there were. Later variables change nothing for it. */
  columns: string[]
}

/** Nothing is made while this document is not there. */
export interface TallySettings {
  /** The oldest first. `variables configure` adds one, and `variables forget` takes one away that no bot reads. */
  registries: KeptRegistry[]
  assets: TalliedAsset[]
  changedTs: number
}

export const keptRegistry = ({
  id,
  settings,
  variables,
}: Registry): KeptRegistry => ({
  id,
  variables: settings,
  columns: variables.map(columnOf),
})

/** Null when today's code would count something else under this id, or asks for settings that it does not have. */
export function registryAgain(kept: KeptRegistry): Registry | null {
  try {
    const registry = createRegistry(kept.variables, kept.columns)
    return registry.id === kept.id ? registry : null
  } catch {
    return null
  }
}

const isSettings = shape<TallySettings>({
  registries: listOf(
    shape<KeptRegistry>({
      id: isText,
      // `keepRegistry` checked them. When later code wants more of them, `registryAgain` gives null for this one alone,
      // and the others go on.
      variables: (value): value is VariableSettings =>
        typeof value === "object" && value !== null,
      columns: listOf(isText),
    })
  ),
  assets: listOf(
    shape<TalliedAsset>({
      // It is a part of a name in the store.
      asset: (value): value is string =>
        typeof value === "string" && /^[A-Z0-9_]+$/.test(value),
      of: oneOf({ market: true, index: true }),
      since: isDay,
      skip: listOf(isDay),
    })
  ),
  changedTs: isMoment,
})

export const tallySettings = jsonDocument<TallySettings>(
  "variables/settings.json",
  (saved) => (isSettings(saved) ? saved : null)
)

/** Null while it is switched off. Throws for a document that cannot be read. */
export async function readTallySettings(
  store: DocumentStore
): Promise<TallySettings | null> {
  const { value, etag } = await tallySettings.load(store)
  if (value === null && etag !== null) throw new Error(DAMAGED)
  return value
}

/** Adds the registry of these variables beside those that are kept, and says for which assets. */
export async function keepRegistry(
  store: DocumentStore,
  {
    variables,
    assets,
  }: Pick<TallySettings, "assets"> & { variables: VariableSettings },
  now: number
): Promise<TallySettings> {
  // It says in words what is wrong with the numbers. The document's own check refuses the rest.
  const added = keptRegistry(createRegistry(variables))
  const before = (await readTallySettings(store))?.registries ?? []
  const settings: TallySettings = {
    registries: [...before.filter(({ id }) => id !== added.id), added],
    ...{ assets, changedTs: now },
  }
  await tallySettings.save(store, settings)
  return settings
}

/** No further day is made for it. What is saved of it stays. */
export async function forgetRegistry(
  store: DocumentStore,
  folder: string,
  now: number
): Promise<TallySettings> {
  const settings = await readTallySettings(store)
  const left = settings?.registries.filter((one) => folderOf(one) !== folder)
  if (!settings || left?.length !== settings.registries.length - 1)
    throw new Error(`No registry ${folder} is kept.`)
  const changed = { ...settings, registries: left, changedTs: now }
  await tallySettings.save(store, changed)
  return changed
}

const DAMAGED =
  "variables/settings.json cannot be read. packages/live/src/variables/tallies.ts says what has to be in it."

const isTally = shape<DayTally>({
  asset: isId,
  day: isInteger,
  registry: isText,
  hours: recordOf(recordOf(shape({ sum: isNumber, seconds: isCount }))),
  sizes: recordOf(isInteger),
})

/** The folder of a registry: its id is too long for a name. */
export const folderOf = ({ id }: Pick<Registry, "id">): string =>
  createHash("sha256").update(id).digest("hex").slice(0, 16)

export const tallyDocument = (
  registry: Registry,
  asset: string,
  day: number
): JsonDocument<DayTally> =>
  jsonDocument<DayTally>(
    `variables/tallies/${folderOf(registry)}/${asset}/${nameOfDay(day)}.json`,
    (saved) =>
      isTally(saved) &&
      saved.asset === asset &&
      saved.day === day &&
      saved.registry === registry.id
        ? saved
        : null
  )

/** The days that a row at `now` is measured against, the oldest first, without those from before the asset began. */
function pastDaysAt(
  { settings }: Registry,
  { since, skip }: TalliedAsset,
  now: number
): number[] {
  const today = dayOf(now - settings.pastAgeSeconds * 1_000)
  const days: number[] = []
  for (let day = today - settings.pastDays; day < today; day++)
    if (day >= dayNamed(since) && !skip.includes(nameOfDay(day))) days.push(day)
  return days
}

/**
 * For `createSeconds`, at the start of a bot and again after every `pastAgeSeconds` past midnight (UTC). With a day in
 * `missing` the numbers would differ from those of the table, so a bot that trades on one waits until it is there, and
 * then hands it in with `Seconds.renewPast`.
 */
export async function readTallies(
  store: DocumentStore,
  registry: Registry,
  asset: TalliedAsset,
  now: number
): Promise<{ tallies: DayTally[]; missing: string[] }> {
  const days = pastDaysAt(registry, asset, now)
  const found = await Promise.all(
    days.map(
      async (day) =>
        (await tallyDocument(registry, asset.asset, day).load(store)).value
    )
  )
  return {
    tallies: found.filter((one) => one !== null),
    missing: days.filter((_, i) => found[i] === null).map(nameOfDay),
  }
}

export interface TallyStatus {
  ts: number
  problems: string[]
}
const isStatus = shape<TallyStatus>({ ts: isMoment, problems: listOf(isText) })
export const tallyStatus = jsonDocument<TallyStatus>(
  "variables/status.json",
  (saved) => (isStatus(saved) ? saved : null)
)

/** It runs three times a day. */
const LATE_MS = 1.5 * DAY_MS

/** For the health check. Nothing is wrong while nobody has switched it on. */
export async function tallyProblems(
  store: DocumentStore,
  now: number
): Promise<string[]> {
  const [settings, { value: status }] = await Promise.all([
    tallySettings.load(store),
    tallyStatus.load(store),
  ])
  if (settings.value === null) return settings.etag === null ? [] : [DAMAGED]
  const last = Math.max(settings.value.changedTs, status?.ts ?? 0)
  return [
    ...(now - last > LATE_MS
      ? [
          `The tallies of the variables have not been kept since ${new Date(last).toISOString().slice(0, 16)}Z: the workflow "Variables" of ktrader-data makes them.`,
        ]
      : []),
    ...(status?.problems ?? []),
  ]
}
