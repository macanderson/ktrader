/**
 * Writes down how every strategy does with paper and with real money, beside what its test
 * had promised (`../track.ts`). Once an hour, and safe to run at any time and twice. It also
 * takes the strategies that are new in the code into the store of the Lab
 * (`takeStrategyCatalog`), which only the Lab and agents read.
 *
 * What the bots made is worked out again from the database at every run, all of it, so a
 * result that came late and a run that was deleted are right an hour later. What a test had
 * shown is written once and stays: it is by the days before that day, so it is the same
 * whether the line is written that evening or a month later. It waits until the test has
 * been through all of those days (`isReadUpTo`). Only a line that is written on its own day
 * also gets the K Profit Score, because the scores of earlier nights are not kept. One of today
 * from an older way of scoring (`../scores.ts`) gives way to the new one, as soon as that is
 * there. One of an earlier day stays as it was written, and `readTrack` leaves it out for good.
 *
 * Every bot that ever traded has lines of its own, also one that was put away. Two paper bots can
 * trade the same strategy on the same market at the same time, and one line for both would count
 * two trades as one.
 *
 * It only reads what the bots wrote, and no bot reads what it writes.
 */
import { type BotSide, newYorkDay, type RunMode } from "@ktrader/core"
import { botOfRun } from "@ktrader/core/bots/run-id"
import { groupBy } from "@ktrader/core/group-by"
import { SCORING } from "@ktrader/core/sim/scoring"
import { STRATEGIES } from "@ktrader/core/strategy/catalog"
import { legRuns } from "@ktrader/core/strategy/run-legs"
import {
  type KnownTest,
  testBefore,
  trackKey,
  type TrackLine,
  type TradedDay,
  tradedDays,
} from "@ktrader/core/strategy/track"
import {
  type CatalogTaken,
  type Db,
  type DocumentStore,
  listEveryRun,
  listLegTallies,
  NO_STRATEGY_STORE,
  notedPayouts,
  takeStrategyCatalog,
  updateDocument,
  type Viewer,
} from "@ktrader/db"
import { factsOf } from "@ktrader/kalshi/contract-kinds"

import { readScores } from "../scores"
import { monthOf, trackDocument, trackMonths } from "../track"
import { readVersionTests, type VersionTest } from "../version-tests"
import { DATASETS } from "./history"
import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { reportOf } from "./report"

export interface TrackRequest extends JobTools {
  /** Whose bots these are, and where the lines go. */
  viewer: Viewer
  openDb: () => Promise<Db | null>
  /** Whose money the runs of each bot traded. */
  modes: Readonly<Record<BotSide, readonly RunMode[]>>
}

export interface TrackDid {
  state: "up_to_date" | "no_file_storage" | "no_database"
  /** Lines of today's record, all months together. */
  lines: number
  /** The months whose document was written: "2026-12". */
  written: string[]
  /** What the store of the Lab took from the code. Null without a database or before its tables are there. */
  catalog: CatalogTaken | null
  problem: string | null
}

export async function runTrack(
  request: TrackRequest
): Promise<JobReport<TrackDid>> {
  const { store, clock, viewer } = request
  const startedTs = clock.now()
  const did: TrackDid = {
    ...{ state: "up_to_date", lines: 0, written: [] },
    ...{ catalog: null, problem: null },
  }
  let catalogLeft: string | null = null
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
    try {
      const taken = await takeStrategyCatalog(db, viewer, STRATEGIES, startedTs)
      if (taken !== NO_STRATEGY_STORE) {
        did.catalog = taken
        catalogLeft = taken.differs.join(" ") || null
      }
    } catch (error) {
      // Beside the main task, so the run has not failed: the next one tries again.
      catalogLeft = `The strategies of the code could not be taken into the Lab. ${sentenceOf(error)}`
    }
    const [traded, months] = await Promise.all([
      readBots(db, request),
      trackMonths(store, viewer),
    ])
    const known = await readTests(store, viewer, traded)
    const today = newYorkDay(startedTs)
    for (const month of new Set([
      ...months,
      ...traded.map(({ live }) => monthOf(live.day)),
    ])) {
      const fresh = traded.filter(({ live }) => monthOf(live.day) === month)
      const now = { lines: 0, isNew: false }
      await updateDocument(
        store,
        trackDocument(viewer, month),
        (saved, isDamaged) => {
          const lines = linesOf(saved?.lines ?? [], fresh, (day) => ({
            test: known.before(day),
            ...(day.live.day === today ? known.scoreOf(day) : { profit: null }),
          }))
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
  return done(catalogLeft)
}

/**
 * The lines of a month after this run. What was read takes the place of what was saved, and
 * a test that was written down stays, and so does a score that was made as today's are. Always
 * in the same order, so that a run without news writes nothing.
 */
function linesOf(
  saved: readonly TrackLine[],
  fresh: readonly TradedDay[],
  test: (day: TradedDay) => Pick<TrackLine, "test"> & Scored
): TrackLine[] {
  const before = new Map(saved.map((line) => [trackKey(line), line]))
  const lines = new Map<string, TrackLine>()
  for (const day of fresh) {
    const old = before.get(trackKey(day))
    const now = test(day)
    const { profit, scoring } = scoreOf(old, now)
    lines.set(trackKey(day), {
      ...day,
      test: old?.test ?? now.test,
      profit,
      ...(scoring !== undefined && { scoring }),
    })
  }
  return [...lines].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, line]) => line)
}

type Scored = Pick<TrackLine, "profit" | "scoring">

/** The score of a line. Without a new one an older one stays where it is, and `readTrack` leaves it out. */
const scoreOf = (old: Scored | undefined, now: Scored): Scored =>
  old && (old.scoring === SCORING || now.profit === null) ? old : now

/** What each bot made, every day of it. */
async function readBots(
  db: Db,
  { store, viewer, modes }: TrackRequest
): Promise<TradedDay[]> {
  const noted = await notedPayouts(store)
  const readSide = async (side: BotSide): Promise<TradedDay[]> => {
    const [runs, filled] = await Promise.all([
      listEveryRun(db, viewer, { modes: modes[side] }),
      Promise.all(
        modes[side].map(async (mode) =>
          (await listLegTallies(db, viewer, mode, { noted })).map((tally) => ({
            tally,
            bot: botOfRun({ id: tally.runId, mode }),
          }))
        )
      ),
    ])
    const runsOf = groupBy(runs, botOfRun)
    const talliesOf = groupBy(filled.flat(), ({ bot }) => bot)
    return [...runsOf].flatMap(([bot, own]) => {
      const split = legRuns(
        own,
        (talliesOf.get(bot) ?? []).map(({ tally }) => tally)
      )
      return tradedDays(
        side,
        split.runs,
        split.tallies,
        (ticker) => factsOf(ticker).series,
        bot
      )
    })
  }
  return (await Promise.all([readSide("real"), readSide("paper")])).flat()
}

/**
 * Whether a test has been through every day before this one. Results come up to hours after
 * the close, and a version that is new in the catalog makes all of them read weeks again.
 */
const isReadUpTo = ({ through }: VersionTest, day: string): boolean =>
  newYorkDay(through) >= day

interface Tests {
  /** By the days before that one. Null without any, and while the test has not been through all of them. */
  before: (part: TradedDay) => KnownTest | null
  scoreOf: (part: TradedDay) => Scored
}

/** What the tests of the traded strategies had shown, on the series that they were traded on. */
async function readTests(
  store: DocumentStore,
  viewer: Viewer,
  traded: readonly TradedDay[]
): Promise<Tests> {
  const wanted = new Set(traded.map(({ series }) => series))
  const key = (strategy: string, series: string) => `${strategy} ${series}`
  const profits = new Map<string, number>()
  const [testOn] = await Promise.all([
    readVersionTests(store, viewer, wanted, "job"),
    ...DATASETS.filter(({ series }) => wanted.has(series)).map(
      async ({ id, series }) => {
        const scores = await readScores(store, viewer, id, "job")
        for (const [hash, line] of Object.entries(scores?.strategies ?? {})) {
          const profit =
            "problem" in line ? null : line.account?.kScores?.profit
          if (profit != null) profits.set(key(hash, series), profit)
        }
      }
    ),
  ])
  return {
    before: ({ strategy, series, live: { day } }) => {
      const test = testOn(strategy, series)
      return test && isReadUpTo(test, day) ? testBefore(test.days, day) : null
    },
    scoreOf({ strategy, series }) {
      const profit = profits.get(key(strategy, series))
      return profit === undefined
        ? { profit: null }
        : { profit, scoring: SCORING }
    },
  }
}
