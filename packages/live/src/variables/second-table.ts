/**
 * Fills the table `second` of the lake: rows of recorded days in, one row out for each second in
 * which a number changed. It runs the code of `@ktrader/core/variables` and adds nothing to it.
 *
 * A table made from sealed rows is sealed. This function does not know which rows are: whoever
 * reads them for it (the lake's `loader`) keeps the two apart, and `cli.ts` leaves out the
 * markets that are sealed for agents.
 */
import { createSeconds } from "@ktrader/core/variables/seconds"
import type { SecondRow, Seconds } from "@ktrader/core/variables/seconds"
import { DAY_MS, dayOf } from "@ktrader/core/variables/past"
import type { DayTally } from "@ktrader/core/variables/past"
import { looksBack } from "@ktrader/core/variables/look-back"
import { columnOf } from "@ktrader/core/variables/registry"
import type { Registry } from "@ktrader/core/variables/registry"
import { closeOf } from "@ktrader/kalshi/tickers"

import { createLakeReader } from "./lake-events"
import type { LakeRow } from "./lake-events"

/** A row of `second`. Beside the common columns: `ticker`, and two columns for each variable. */
export type TableRow = Record<string, string | number | null>

/** Each variable has its value under its own name and the number behind it with `_raw` after it. */
export const rawColumn = (column: string): string => `${column}_raw`

export function toTableRow(
  { kind, of, ts, raw, value }: SecondRow,
  columns: Seconds["columns"],
  registry: string
): TableRow {
  const row: TableRow = {
    recv_ns: `${ts}000000`,
    // Made from many files, so none is named.
    node: "",
    src_key: "",
    src_line: 0,
    ts_ms: String(ts),
    sent_ms: "0",
    extra: JSON.stringify({ registry }),
    ticker: of,
  }
  columns[kind].forEach((name, i) => {
    row[name] = value[i] ?? null
    row[rawColumn(name)] = raw[i] ?? null
  })
  return row
}

/** What the table's columns mean, one for each variable. For its creator and its readers. */
export const describe = ({ variables }: Registry) =>
  variables.map((variable) => ({
    column: columnOf(variable),
    of: variable.of,
    ageSeconds: variable.inputs,
    looksBack: looksBack(variable),
    value:
      variable.unit === "itself"
        ? "the same as the raw number"
        : "times its usual size at this hour of the past days",
    raw: variable.rawUnit,
    meaning: variable.meaning,
  }))

export interface SecondTableOptions {
  registry: Registry
  /**
   * The days to fill, as midnights (UTC) in ms: from the first up to the second. Rows from before
   * the first only warm up. Give some minutes of them, and for books the whole hour, because the
   * tape asks for every book once an hour. A market unknown at midnight has no numbers yet.
   * A market whose last change or trade lies before the warm-up counts for "usual" only from its
   * next one on (`COUNTING`), so give every day of one table a warm-up of the same length.
   */
  from: number
  until: number
  /**
   * When the rows begin of all but the contracts' own facts and their minutes, in ms: the start of the warm-up. Those two
   * begin long before it, and what they say is only taken in until then (`startTs` of `createSeconds`). Left out, every
   * second from the first row on is worked out: the same table, after a month of seconds that nobody wants.
   */
  startTs?: number
  /** The tallies of earlier days. Without them the numbers have no past to be read against. */
  tallies: readonly DayTally[]
  /**
   * Tallies that were not there in time, each with the moment in ms from which on it was. The table then has the numbers of
   * a bot that got them late (`Seconds.renewPast`), to compare with what that bot noted. Everything that it is measured
   * against has to be given, also days that are filled here, and no tallies are made.
   */
  late?: readonly { seenTs: number; tally: DayTally }[]
  /** Waits for a promise, so that a slow reader holds the rows back. Leave it out when only the tallies are wanted. */
  write?: (row: TableRow) => void | Promise<void>
}

export interface SecondTableResult {
  /** What the filled days were like. Save them: the later days and the bot are measured against them. None with `late`. */
  tallies: DayTally[]
  arrivals: ReturnType<Seconds["arrivals"]>
  rows: number
}

export async function fillSecondTable(
  rows: Iterable<LakeRow> | AsyncIterable<LakeRow>,
  { registry, from, until, startTs, tallies, late, write }: SecondTableOptions
): Promise<SecondTableResult> {
  // Half a day would pass for a quiet one in everything that is measured against it.
  if (from % DAY_MS !== 0 || until % DAY_MS !== 0 || until <= from)
    throw new Error("Fill whole UTC days: `from` and `until` are midnights.")
  const [firstDay, lastDay] = [dayOf(from), dayOf(until) - 1]
  const saved = new Map<string, DayTally[]>()
  const save = (tally: DayTally): void =>
    void saved.set(tally.asset, [...(saved.get(tally.asset) ?? []), tally])
  for (const tally of tallies) if (late || tally.day < firstDay) save(tally)
  const waiting = late?.toSorted((a, b) => a.seenTs - b.seenTs) ?? []
  const made = new Map<string, DayTally>()
  /** By name and day. A finished tally never changes again, so it does not matter when it is noted. */
  const note = (some: readonly DayTally[]): void => {
    for (const tally of some)
      if (tally.day >= firstDay && tally.day <= lastDay)
        made.set(`${tally.day} ${tally.asset}`, tally)
  }
  const seconds: Seconds = createSeconds({
    registry,
    closeOf,
    startTs,
    makesTallies: late === undefined,
    tallies(asset) {
      if (late) return saved.get(asset) ?? []
      const own = seconds.tallies(asset)
      note(own)
      return [
        ...(saved.get(asset) ?? []),
        ...own.filter(({ day }) => day >= firstDay),
      ]
    },
  })
  const read = createLakeReader()
  let count = 0
  const put = async (some: readonly SecondRow[]): Promise<void> => {
    for (const row of some) {
      if (row.ts <= from) continue
      await write?.(toTableRow(row, seconds.columns, registry.id))
      count += 1
    }
  }
  /** Takes what came late up to `now`. */
  const catchUp = async (now: number): Promise<void> => {
    for (let one = waiting[0]; one && one.seenTs <= now; one = waiting[0]) {
      waiting.shift()
      save(one.tally)
      await put(seconds.renewPast(one.seenTs, one.tally.asset))
    }
  }
  let last = -Infinity
  for await (const row of rows)
    for (const event of read(row)) {
      if (event.seenTs < last)
        throw new Error(
          `The rows are not sorted by recv_ns, and bars by when they were known (arrivedNs): ${event.seenTs} ms comes after ${last} ms.`
        )
      last = event.seenTs
      if (last > until) continue
      await catchUp(last)
      await put(seconds.hear(event))
    }
  await catchUp(until)
  // Up to and including midnight, which is the last second of the last day.
  await put(seconds.advance(until + 1))
  if (!late) note(seconds.tallies())
  return {
    tallies: [...made.values()],
    arrivals: seconds.arrivals(),
    rows: count,
  }
}
