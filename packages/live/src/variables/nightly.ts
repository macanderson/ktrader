/**
 * Keeps the tallies of finished days where a bot can read them (`tallies.ts`). `variables nightly` runs it, from a
 * workflow of ktrader-data: the lake answers the judge's login there, and the app's server cannot reach the lake.
 *
 * A tally never changes once it is saved, so a day is only taken when the lake has it whole: it is over, its rows were
 * counted against the raw files, none of its files is hidden, and it has rows at all. Each asset goes by itself and from
 * its oldest day on, because volume bars are measured against the days before. The first day that cannot be made ends
 * the asset for this run. When it never will be there, name it in `skip` (`variables/settings.json`).
 *
 * All of that for each registry of the settings by itself, the oldest first: a bot that runs reads one of them. So two
 * registries cost two readings of the lake.
 */
import { DAY_MS } from "@ktrader/core/variables/past"
import type { DayTally } from "@ktrader/core/variables/past"
import type { Registry } from "@ktrader/core/variables/registry"
import type { DocumentStore } from "@ktrader/db"

import { mayBeSealed } from "../jobs/seal"
import { readLakeState } from "../lake-state"
import type { LakeRow } from "./lake-events"
import { fillSecondTable } from "./second-table"
import {
  dayNamed,
  folderOf,
  nameOfDay,
  readTallies,
  readTallySettings,
  registryAgain,
  tallyDocument,
  tallyStatus,
} from "./tallies"
import type { TalliedAsset } from "./tallies"
import { withoutSealed } from "./without-sealed"

/** The tape asks for every book once an hour, so after an hour each one is known. */
const WARM_UP_MS = 60 * 60_000
/** An index is known from its next reading on, but its longest span has to be whole by midnight. */
const warmUpOf = (
  { settings: { indexSpansSeconds } }: Registry,
  { of }: Pick<TalliedAsset, "of">
): number =>
  of === "market"
    ? WARM_UP_MS
    : Math.max(WARM_UP_MS, (indexSpansSeconds?.at(-1) ?? 0) * 1_000)
/** The lake counts a day some hours after its end, one an hour. */
const COUNTED_WITHIN_MS = 2 * DAY_MS

export interface Lake {
  check(day: number): Promise<{
    /** Who asks. `author` gets no row of the last weeks, and is not told so. */
    login: string
    /** Files of the day and of the evening before whose rows nobody gets yet. */
    hidden: number
  }>
  rows(
    asset: Pick<TalliedAsset, "asset" | "of">,
    from: number,
    until: number
  ): AsyncIterable<LakeRow>
}

export interface Kept {
  /** "KXMADEUP15M 2030-01-01", and of which registry when it is not the newest. */
  made: string[]
  /** One sentence for each asset that stands still and should not. */
  problems: string[]
}

async function* counting<T>(
  rows: AsyncIterable<T>,
  one: () => void
): AsyncGenerator<T> {
  for await (const row of rows) {
    one()
    yield row
  }
}

/** Several lists that are sorted by `recv_ns`, as one. */
async function* inOneLine(
  lists: readonly AsyncIterable<LakeRow>[]
): AsyncGenerator<LakeRow> {
  const readers = lists.map((list) => list[Symbol.asyncIterator]())
  const heads = await Promise.all(readers.map((reader) => reader.next()))
  for (;;) {
    let next = -1
    let least: bigint | null = null
    heads.forEach((head, i) => {
      const ns = head.done ? null : BigInt(String(head.value.recv_ns))
      if (ns !== null && (least === null || ns < least)) [next, least] = [i, ns]
    })
    const [head, reader] = [heads[next], readers[next]]
    if (!head || head.done || !reader) return
    yield head.value
    heads[next] = await reader.next()
  }
}

/** The rows of an asset, and for an index those of the indexes that it is read against. */
function rowsFor(
  lake: Lake,
  { settings }: Registry,
  asset: TalliedAsset,
  from: number,
  until: number
): AsyncIterable<LakeRow> {
  const own = lake.rows(asset, from, until)
  if (asset.of === "market") return own
  const others = (settings.leadingIndexes ?? [])
    .filter((id) => id !== asset.asset)
    .map((id) => lake.rows({ asset: id, of: "index" }, from, until))
  return others.length === 0 ? own : inOneLine([own, ...others])
}

/** Why the lake cannot give this day whole. */
async function notWhole(lake: Lake, day: number): Promise<string | null> {
  const { login, hidden } = await lake.check(day)
  return login !== "judge"
    ? `the lake was asked as ${login}, which does not get every row: use the role of the judge`
    : hidden > 0
      ? `${hidden} of its files are hidden until the lake has sorted them`
      : null
}

/** The tally of one finished day, or why there is none. */
async function tallyOf(
  { store, lake }: { store: DocumentStore; lake: Lake },
  registry: Registry,
  asset: TalliedAsset,
  day: number
): Promise<DayTally | string> {
  const from = day * DAY_MS
  const until = from + DAY_MS
  if (asset.of === "market" && mayBeSealed(asset.asset, until, "agent"))
    return "its markets are sealed, or its name does not say whether they are"
  const before = await notWhole(lake, day)
  if (before !== null) return before
  let heard = 0
  const { tallies } = await fillSecondTable(
    counting(
      withoutSealed(
        rowsFor(lake, registry, asset, from - warmUpOf(registry, asset), until),
        "agent",
        () => undefined
      ),
      () => heard++
    ),
    {
      registry,
      ...{ from, until },
      // Those that its first second needs are also all that its last one does.
      tallies: [
        ...(await readTallies(store, registry, asset, from)).tallies,
        ...(await readTallies(store, registry, asset, until)).tallies,
      ].filter(
        (one, i, all) => all.findIndex(({ day }) => day === one.day) === i
      ),
    }
  )
  // A file can have been hidden while the day was read.
  const after = await notWhole(lake, day)
  if (after !== null) return after
  const tally = tallies.find((one) => one.asset === asset.asset)
  return tally === undefined || heard === 0
    ? "the lake has no row of it. Name the day in skip when that is right"
    : tally
}

export async function keepTallies(
  parts: { store: DocumentStore; lake: Lake },
  {
    now,
    most = 3,
    say = () => undefined,
  }: {
    now: number
    /** How many days of each asset one run makes. */
    most?: number
    say?: (line: string) => void
  }
): Promise<Kept | "off"> {
  const { store } = parts
  const settings = await readTallySettings(store)
  if (settings === null) return "off"
  const counted = new Map(
    (await readLakeState(store))?.counted.map(({ day, state }) => [day, state])
  )
  const kept: Kept = { made: [], problems: [] }

  async function goOn(
    registry: Registry,
    asset: TalliedAsset,
    /** Empty for the newest registry, which most of this is about. */
    forWhom: string
  ): Promise<void> {
    let left = most
    for (let day = dayNamed(asset.since); (day + 1) * DAY_MS <= now; day++) {
      const name = nameOfDay(day)
      if (asset.skip.includes(name)) continue
      const document = tallyDocument(registry, asset.asset, day)
      const { value, etag } = await document.load(store)
      if (value !== null) continue
      if (left === 0) return
      const stop = (why: string): void =>
        void kept.problems.push(
          `The variables have no tally of ${asset.asset} for ${name}${forWhom}: ${why}.`
        )
      if (etag !== null) return stop("what is saved of it cannot be read")
      const state = counted.get(name)
      if (state === "differs")
        return stop("the lake does not have what the raw files have")
      if (state !== "verified") {
        if (now - (day + 1) * DAY_MS > COUNTED_WITHIN_MS)
          stop("nobody has counted its rows in the lake")
        return
      }
      const made = await tallyOf(parts, registry, asset, day)
      if (typeof made === "string") return stop(made)
      // Null when another run was first, with the same rows.
      await document.replace(store, made, null)
      kept.made.push(`${asset.asset} ${name}${forWhom}`)
      say(`${asset.asset} ${name}${forWhom}`)
      left -= 1
    }
  }

  for (const one of settings.registries) {
    const registry = registryAgain(one)
    const forWhom =
      one === settings.registries.at(-1)
        ? ""
        : ` of the registry ${folderOf(one)}`
    if (registry === null) {
      kept.problems.push(
        `The code no longer counts as the registry ${folderOf(one)} did, so a bot that reads it gets no new day. Bring back what it counted beside what is new, or run variables forget when no bot reads it.`
      )
      continue
    }
    for (const asset of settings.assets)
      try {
        await goOn(registry, asset, forWhom)
      } catch (error) {
        // One asset that fails does not hold up the others.
        kept.problems.push(
          `The tallies of ${asset.asset}${forWhom} failed: ${error instanceof Error ? error.message : String(error)}`
        )
      }
  }
  await tallyStatus.save(store, { ts: now, problems: kept.problems })
  return kept
}
