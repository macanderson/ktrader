/** The runs of a bot in a span of time with their fills, their trades and their lines of the signal log. Only reads. */
import type { SignalEntry } from "@ktrader/core"
import { legsOf } from "@ktrader/core/plan-legs"
import { runLedger } from "@ktrader/core/records/run-ledger"
import type { LedgerFill, LedgerTrade } from "@ktrader/core/records/run-ledger"
import type { Ending } from "@ktrader/core/market"
import type { Rule } from "@ktrader/core/rule"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import {
  botIdOf,
  listDeletedRuns,
  listEveryRun,
  listRunFills,
  notedPayouts,
  readBotStatus,
  readRunSignals,
  withoutRuns,
} from "@ktrader/db"
import type { BotRun, Db } from "@ktrader/db"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import { lastSigns } from "../bots/runs"
import type { BotTools } from "./service"

/** The log is read in pieces, because one read has an end (`MOST_RUN_LINES`). */
const PIECE = 6.5 * 3_600_000
const PIECES_AT_ONCE = 4

interface Span {
  fromTs: number
  toTs: number
}

export interface RunIn extends Span {
  run: BotRun
  legs: {
    id: string | null
    version: { hash: string; rule: Rule }
    trades: (series: string) => boolean
  }[]
  /** Those of the span. */
  signals: SignalEntry[]
  /** Those of the whole run. */
  fills: LedgerFill[]
  trades: LedgerTrade[]
}

/** Every run that traded in the span. `fromTs` and `toTs` of each are those of the run. A deleted run is not in it. */
export async function readRunsIn(
  tools: BotTools,
  db: Db,
  { fromTs, toTs }: Span
): Promise<{ runs: RunIn[]; results: Map<string, Ending> }> {
  const { store, viewer } = tools
  const [every, deleted, noted, status] = await Promise.all([
    listEveryRun(db, viewer, { botId: botIdOf(viewer) }),
    listDeletedRuns(db, viewer),
    notedPayouts(store),
    readBotStatus(store, viewer),
  ])
  const gone = deleted.map(({ runId }) => runId)
  const begun = every.filter(
    ({ id, startedTs }) => startedTs < toTs && !gone.includes(id)
  )
  const spanOf = await lastSigns(tools, begun, every)
  const untilOf = (run: BotRun): number => spanOf(run).untilTs
  const runs = begun.filter((run) => untilOf(run) >= fromTs)
  const fills = await listRunFills(db, viewer, runs, noted)

  const linesOf = async (run: BotRun): Promise<SignalEntry[]> => {
    const begin = Math.max(run.startedTs, fromTs)
    const end = Math.min(untilOf(run), toTs)
    const pieces: number[] = []
    for (let at = begin; at <= end; at += PIECE) pieces.push(at)
    const lines = new Map<number, SignalEntry>()
    // A few at a time: a long span has many, and each can hold many files.
    for (let n = 0; n < pieces.length; n += PIECES_AT_ONCE) {
      const read = await Promise.all(
        pieces
          .slice(n, n + PIECES_AT_ONCE)
          .map((at) =>
            readRunSignals(
              ...([store, viewer] as const),
              { id: run.id, startedTs: at, endedTs: Math.min(end, at + PIECE) },
              status?.signals.seq ?? 0
            )
          )
      )
      // Two pieces that lie side by side share the lines around their border.
      for (const entry of read.flat()) lines.set(entry.seq, entry)
    }
    return withoutRuns(
      [...lines.values()].sort((a, b) => a.seq - b.seq),
      gone
    )
  }
  const read = async (run: BotRun): Promise<RunIn> => {
    const signals = await linesOf(run)
    const own = fills.of(run.id)
    return {
      run,
      ...{ fromTs: run.startedTs, toTs: untilOf(run), signals, fills: own },
      legs: legsOf(run.plan, DEFAULT_SERIES).map(({ id, rule, markets }) => ({
        id,
        version: { hash: bodyHash(rule), rule },
        trades: (series: string) =>
          markets.some((market) => market.series === series),
      })),
      trades: runLedger({
        ...{ runId: run.id, fills: own, plans: fills.plans, signals },
        results: fills.results,
      }),
    }
  }
  return { runs: await Promise.all(runs.map(read)), results: fills.results }
}
