/**
 * What came of a change to a bot: how its account grew in the days after it, to stand beside
 * what was expected of it in the log of changes. Counted from the fills and the results of the
 * markets, like every run (`app/api/bots/runs.ts`).
 *
 * It is no proof that the change did it: everything that the bot made in those days is in it,
 * also after another change.
 */
import { botOfRun } from "@ktrader/core/bots/run-id"
import {
  type GrowthPart,
  growthADay,
} from "@ktrader/core/capture/growth-between"
import { type LedgerTrade, runLedger } from "@ktrader/core/records/run-ledger"
import {
  type BotRun,
  type Db,
  type DocumentStore,
  listDeletedRuns,
  listEveryRun,
  listRunFills,
  notedPayouts,
  ownerOfBot,
  readBotStatus,
  readRunSignals,
  type Viewer,
  withoutRuns,
} from "@ktrader/db"

const DAY = 24 * 60 * 60_000
/** The week after a change is counted, and a shorter time until it is over. */
const MOST_MS = 7 * DAY

export interface ChangeResult {
  /** Growth of the account a day, in percent. */
  percentADay: number
  /** The days it is counted over, with one decimal. */
  days: number
  /** Trades with a result that the bot opened in those days. */
  trades: number
}

export interface Changed {
  ts: number
  bot: { id: string; side: "real" | "paper" }
}

/**
 * One answer for each change, in their order. Null while less than a day has passed, and
 * where nobody knows what the account was worth.
 */
export async function changeResults(
  changed: readonly Changed[],
  {
    db,
    store,
    viewer,
    now,
  }: { db: Db; store: DocumentStore; viewer: Viewer; now: number }
): Promise<(ChangeResult | null)[]> {
  const untilOf = ({ ts }: Changed): number => Math.min(now, ts + MOST_MS)
  const ripe = changed.filter((one) => untilOf(one) - one.ts >= DAY)
  if (ripe.length === 0) return changed.map(() => null)

  const [every, deleted, noted] = await Promise.all([
    listEveryRun(db, viewer),
    listDeletedRuns(db, viewer),
    notedPayouts(store),
  ])
  const gone = deleted.map(({ runId }) => runId)
  const runsOf = (one: Changed): BotRun[] =>
    every.filter(
      (run) =>
        botOfRun(run) === one.bot.id &&
        !gone.includes(run.id) &&
        run.startedTs < untilOf(one) &&
        (run.endedTs ?? Infinity) > one.ts
    )
  const fills = await listRunFills(
    db,
    viewer,
    [...new Set(ripe.flatMap(runsOf))],
    noted
  )

  const worthBefore = async (
    { bot }: Changed,
    run: BotRun,
    ts: number
  ): Promise<number | null> => {
    const owner = ownerOfBot(viewer, bot)
    const status = await readBotStatus(store, owner)
    const lines = withoutRuns(
      await readRunSignals(
        store,
        owner,
        { id: run.id, startedTs: ts, endedTs: ts },
        status?.signals.seq ?? 0
      ),
      gone
    )
    // The signal of the order is written down just before the order trades.
    const before = lines.flatMap(({ line }) =>
      line.kind === "signal" && line.worth !== undefined && line.ts <= ts
        ? [line.worth]
        : []
    )
    return before.at(-1) ?? null
  }

  const resultOf = async (one: Changed): Promise<ChangeResult | null> => {
    const until = untilOf(one)
    let trades = 0
    const parts = await Promise.all(
      runsOf(one).map(async (run): Promise<GrowthPart | "none" | null> => {
        const own = runLedger({
          runId: run.id,
          fills: fills.of(run.id),
          plans: fills.plans,
          signals: [],
          results: fills.results,
        }).filter(
          (trade): trade is LedgerTrade & { pnl: number } =>
            trade.pnl !== null &&
            trade.bought.fromTs >= one.ts &&
            trade.bought.fromTs < until
        )
        if (own.length === 0) return "none"
        trades += own.length
        const first = Math.min(...own.map(({ bought }) => bought.fromTs))
        const worth = await worthBefore(one, run, first)
        return worth === null
          ? null
          : { worth, pnl: own.reduce((sum, { pnl }) => sum + pnl, 0) }
      })
    )
    if (parts.includes(null)) return null
    const share = growthADay(
      parts.filter(
        (part): part is GrowthPart => part !== "none" && part !== null
      ),
      until - one.ts
    )
    return share === null
      ? null
      : {
          percentADay: 100 * share,
          days: Math.round((10 * (until - one.ts)) / DAY) / 10,
          trades,
        }
  }
  return Promise.all(
    changed.map((one) =>
      ripe.includes(one) ? resultOf(one) : Promise.resolve(null)
    )
  )
}
