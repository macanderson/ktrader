/**
 * Writes down how every strategy does with paper and with real money, beside what its test
 * had promised (`../track.ts`). Once an hour, and safe to run at any time and twice.
 *
 * What the bots made is worked out again from the database at every run, so a result that
 * came late and a run that was deleted are right an hour later. What a test had shown is
 * written once and stays: it is by the days before that day, so it is the same whether the
 * line is written that evening or a month later. Only a line that is written on its own day
 * also gets the K Profit Score, because the scores of earlier nights are not kept.
 *
 * It only reads what the bots wrote, and no bot reads what it writes.
 */
import { type BotSide, newYorkDay, type RunMode } from "@ktrader/core"
import type { DayTally } from "@ktrader/core/sim/stats"
import { legRuns } from "@ktrader/core/strategy/run-legs"
import {
  testBefore,
  trackKey,
  type TrackLine,
  type TradedDay,
  tradedDays,
} from "@ktrader/core/strategy/track"
import {
  type Db,
  type DocumentStore,
  listDeletedRuns,
  listLegTallies,
  listRuns,
  notedPayouts,
  updateDocument,
  type Viewer,
} from "@ktrader/db"
import { factsOf } from "@ktrader/kalshi/contract-kinds"

import { PAST_SERIES } from "../bars"
import { readScores } from "../scores"
import { readStrategies } from "../strategies"
import { monthOf, trackDocument, trackMonths } from "../track"
import { DATASETS } from "./history"
import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { reportOf } from "./report"

/** Fills of one mode that are read, a line for each run, strategy and market. More is years of trading. */
const MOST_TALLIES = 5_000

export interface TrackRequest extends JobTools {
  /** Whose bots these are, and where the lines go. */
  viewer: Viewer
  openDb: () => Promise<Db | null>
  /** Whose money the runs of each bot traded. */
  modes: Readonly<Record<BotSide, readonly RunMode[]>>
  /** For tests. */
  mostTallies?: number
}

export interface TrackDid {
  state: "up_to_date" | "no_file_storage" | "no_database"
  /** Lines of today's record, all months together. */
  lines: number
  /** The months whose document was written: "2026-12". */
  written: string[]
  problem: string | null
}

export async function runTrack(
  request: TrackRequest
): Promise<JobReport<TrackDid>> {
  const { store, clock, viewer } = request
  const startedTs = clock.now()
  const did: TrackDid = {
    ...{ state: "up_to_date", lines: 0, written: [], problem: null },
  }
  const done = (left: string | null = null) =>
    reportOf("track", request, startedTs, {
      did,
      left,
      missing: did.state === "no_database" ? ["database"] : [],
      failed:
        did.problem === null
          ? null
          : `The track of the strategies could not be written. ${did.problem}`,
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done("The track needs file storage. Nothing was read.")
  }
  try {
    const db = await request.openDb()
    if (!db) {
      did.state = "no_database"
      return done("There is no database to read the trades of the bots from.")
    }
    const [read, deleted, months] = await Promise.all([
      readBots(db, request),
      listDeletedRuns(db, viewer),
      trackMonths(store, viewer),
    ])
    const known = await readTests(store, viewer, read.days)
    const today = newYorkDay(startedTs)
    const gone = new Set(deleted.map(({ runId }) => runId))
    for (const month of new Set([
      ...months,
      ...read.days.map(({ live }) => monthOf(live.day)),
    ])) {
      const fresh = read.days.filter(({ live }) => monthOf(live.day) === month)
      const now = { lines: 0, isNew: false }
      await updateDocument(
        store,
        trackDocument(viewer, month),
        (saved, isDamaged) => {
          const lines = linesOf(saved?.lines ?? [], fresh, {
            keep: (line) =>
              isBeforeRead(line, read.wholeAfter) &&
              !line.runs.some((run) => gone.has(run)),
            test: (day) => ({
              test: testBefore(known.daysOf(day), day.live.day),
              profit: day.live.day === today ? known.profitOf(day) : null,
            }),
          })
          now.lines = lines.length
          now.isNew =
            isDamaged ||
            JSON.stringify(lines) !== JSON.stringify(saved?.lines ?? [])
          return now.isNew ? { lines } : null
        }
      )
      did.lines += now.lines
      if (now.isNew) did.written.push(month)
    }
  } catch (error) {
    did.problem = sentenceOf(error)
  }
  return done()
}

/**
 * The lines of a month after this run. What was read takes the place of what was saved, and
 * a test that was written down stays. Always in the same order, so that a run without news
 * writes nothing.
 */
function linesOf(
  saved: readonly TrackLine[],
  fresh: readonly TradedDay[],
  {
    keep,
    test,
  }: {
    /** Whether a saved line stays that the database did not give again. */
    keep: (line: TrackLine) => boolean
    test: (day: TradedDay) => Pick<TrackLine, "test" | "profit">
  }
): TrackLine[] {
  const before = new Map(saved.map((line) => [trackKey(line), line]))
  const lines = new Map<string, TrackLine>()
  for (const line of saved) if (keep(line)) lines.set(trackKey(line), line)
  for (const day of fresh) {
    const old = before.get(trackKey(day))
    const now = test(day)
    lines.set(trackKey(day), {
      ...day,
      test: old?.test ?? now.test,
      profit: old?.profit ?? now.profit,
    })
  }
  return [...lines].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, line]) => line)
}

/** Whether a day lies before what the database was asked for. Its line is then all that is known of it. */
const isBeforeRead = (
  { side, live }: TradedDay,
  wholeAfter: BotDays["wholeAfter"]
): boolean => live.day <= (wholeAfter[side] ?? "")

interface BotDays {
  days: TradedDay[]
  /** Every trade after this day was read. Null when all of them were. */
  wholeAfter: Readonly<Record<BotSide, string | null>>
}

async function readBots(
  db: Db,
  { store, viewer, modes, mostTallies = MOST_TALLIES }: TrackRequest
): Promise<BotDays> {
  const noted = await notedPayouts(store)
  const readBot = async (side: BotSide) => {
    const [runs, filled] = await Promise.all([
      allRuns(db, viewer, modes[side]),
      Promise.all(
        modes[side].map((mode) =>
          listLegTallies(db, viewer, mode, mostTallies, noted)
        )
      ),
    ])
    // The oldest day of a list that was cut can lack some of its trades.
    const cut = filled
      .filter((tallies) => tallies.length >= mostTallies)
      .map((tallies) => newYorkDay(Math.min(...tallies.map(({ ts }) => ts))))
    const wholeAfter = cut.sort().at(-1) ?? null
    const split = legRuns(runs, filled.flat())
    return {
      days: tradedDays(
        side,
        split.runs,
        split.tallies,
        (ticker) => factsOf(ticker).series
      ).filter(({ live }) => live.day > (wholeAfter ?? "")),
      wholeAfter,
    }
  }
  const [paper, real] = await Promise.all([readBot("paper"), readBot("real")])
  return {
    days: [...real.days, ...paper.days],
    wholeAfter: { paper: paper.wholeAfter, real: real.wholeAfter },
  }
}

async function allRuns(db: Db, viewer: Viewer, modes: readonly RunMode[]) {
  const runs = []
  let cursor = undefined
  do {
    const page: Awaited<ReturnType<typeof listRuns>> = await listRuns(
      db,
      viewer,
      { cursor, limit: 500, modes }
    )
    runs.push(...page.rows)
    cursor = page.next ?? undefined
  } while (cursor !== undefined)
  return runs
}

interface Tests {
  daysOf: (part: TradedDay) => readonly DayTally[]
  profitOf: (part: TradedDay) => number | null
}

/** What the tests of the traded strategies had shown, on the series that they were traded on. */
async function readTests(
  store: DocumentStore,
  viewer: Viewer,
  traded: readonly TradedDay[]
): Promise<Tests> {
  const wanted = PAST_SERIES.filter((series) =>
    traded.some((one) => one.series === series)
  )
  const key = (strategy: string, series: string) => `${strategy} ${series}`
  const days = new Map<string, readonly DayTally[]>()
  const profits = new Map<string, number>()
  await Promise.all([
    ...wanted.flatMap((series) =>
      ([undefined, "nightly"] as const).map(async (numbers) => {
        const record = await readStrategies(store, viewer, series, numbers)
        // A version is in one of the two documents.
        for (const version of record?.versions ?? [])
          days.set(key(version.hash, series), version.days)
      })
    ),
    ...DATASETS.filter(({ series }) => wanted.includes(series)).map(
      async ({ id, series }) => {
        const scores = await readScores(store, viewer, id)
        for (const [hash, line] of Object.entries(scores?.strategies ?? {})) {
          const profit =
            "problem" in line ? null : line.account?.kScores?.profit
          if (profit != null) profits.set(key(hash, series), profit)
        }
      }
    ),
  ])
  return {
    daysOf: ({ strategy, series }) => days.get(key(strategy, series)) ?? [],
    profitOf: ({ strategy, series }) =>
      profits.get(key(strategy, series)) ?? null,
  }
}
