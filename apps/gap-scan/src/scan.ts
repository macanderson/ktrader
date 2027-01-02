/**
 * One watch: from the moment the scanner is switched on until it is switched off. It lists what
 * is open, keeps the books of the chosen contracts, hands every message to `GapScanner` and saves
 * what comes out. It reads from Kalshi and writes documents, and there is nothing in this program
 * that could place an order.
 */
import type { Agent } from "node:http"

import type { Line } from "@ktrader/core/gap-scan/line"
import type { PaperState } from "@ktrader/core/gap-scan/paper"
import {
  OPEN_SHOWN,
  type ScanStatus,
  STATUS_EVERY_MS,
} from "@ktrader/core/gap-scan/report"
import { GapScanner } from "@ktrader/core/gap-scan/scanner"
import type { DocumentStore } from "@ktrader/db/blob"
import { scanPaper, scanStatus } from "@ktrader/db/gap-scan"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import type { Dial } from "@ktrader/kalshi/connection"
import {
  optional,
  readFlag,
  readPrice,
  readRows,
  readText,
} from "@ktrader/kalshi/wire"
import type { Clock } from "@ktrader/live/clock"

import { BookKeeper } from "./book-keeper"
import { chooseLines } from "./choose"
import type { Config } from "./config"
import { Feed } from "./feed"
import { type Listed, readOpen, readSeries } from "./listing"
import { type Log, reasonOf } from "./log"
import { Meter } from "./meter"
import { linesFrom } from "./rules/lines"

const TICK_MS = 50
const SAVE_EVERY_MS = 60_000
const EXCHANGE_EVERY_MS = 30_000
/** A list that failed is tried again after this long. */
const RETRY_MS = 60_000
/** A fresh copy of these books is asked for once after this long, to check a gap against. */
const CHECK_AFTER_MS = 20
/** Results are asked for this long after Kalshi expected them, when the news did not bring them. */
const RESULT_AFTER_MS = 10 * 60_000
const RESULTS_EVERY_MS = 10 * 60_000
const MOST_ASKED = 100

export interface ScanOptions {
  config: Config
  rest: Pick<KalshiRest, "read">
  store: DocumentStore
  clock: Clock
  log: Log
  socketUrl: string
  agent?: Agent
  dial?: Dial
}

export class Scan {
  private readonly run: string
  private readonly startedTs: number
  private readonly feed: Feed
  private readonly keeper: BookKeeper
  private readonly meter: Meter
  private readonly stops: (() => void)[] = []
  private readonly doubts = new Set<string>()
  private lines = new Map<string, Line>()
  private listed: Pick<Listed, "skipped"> & {
    ts: number | null
    wanted: number
    overLimit: number
    unread: number
    series: number
  } = {
    skipped: { sealed: 0, fees: 0, unread: 0 },
    ts: null,
    wanted: 0,
    overLimit: 0,
    unread: 0,
    series: 0,
  }
  private readonly problems = new Map<string, string>()
  private watchedTs: number
  private isStopped = false
  private work: Promise<unknown> = Promise.resolve()

  private readonly gaps: GapScanner
  /** When Kalshi said that a contract ends at another time than its list had. */
  private readonly ends = new Map<string, number>()
  private readonly pausedTs = new Map<string, number>()

  private constructor(
    private readonly options: ScanOptions,
    saved: PaperState | null
  ) {
    const { clock, config, store, socketUrl, agent, dial } = options
    const now = clock.now()
    this.startedTs = this.watchedTs = now
    this.run = new Date(now).toISOString().replaceAll(/[-:]|\.\d+/g, "")
    this.keeper = new BookKeeper(store)
    this.meter = new Meter(now)
    const { keeper } = this
    this.gaps = new GapScanner(
      this.run,
      {
        onOpen: (gap) => {
          keeper.opened(gap)
        },
        onClose: (gap) => {
          keeper.closed(gap)
        },
        onTry: (one) => {
          keeper.tried(one)
        },
        onPaid: (one) => {
          keeper.paid(one)
        },
        onIgnored: (what) => {
          keeper.ignored(what, clock.now())
        },
        onDoubt: (tickers) => {
          for (const ticker of tickers) this.doubts.add(ticker)
        },
      },
      saved ?? undefined
    )
    this.feed = new Feed(
      {
        url: socketUrl,
        credentials: config.credentials,
        now: () => clock.now(),
        timers: clock,
        ...(agent && { agent }),
        ...(dial && { dial }),
      },
      {
        onBook: (ticker, bids, asks) => {
          this.prove()
          this.gaps.snapshot(ticker, bids, asks, clock.now())
        },
        onChange: (ticker, side, price, delta, ts) => {
          this.prove()
          const at = clock.now()
          // A book that did not hold that much is wrong: only a whole new one helps.
          if (
            !this.gaps.change(
              ticker,
              side,
              price,
              delta,
              Math.min(ts ?? at, at),
              at
            )
          )
            this.feed.refresh([ticker])
        },
        onBreak: () => {
          this.gaps.lost(this.gaps.tickers(), clock.now())
        },
        onPause: (ticker, isPaused) => {
          this.pause(ticker, isPaused)
        },
        onEnd: (ticker, closeTs) => {
          this.ends.set(ticker, closeTs)
        },
        onPaid: (ticker, yes) => {
          this.pause(ticker, true)
          this.gaps.paid(ticker, yes)
        },
      }
    )
  }

  static async start(options: ScanOptions): Promise<Scan> {
    const { value: saved } = await scanPaper.load(options.store)
    const scan = new Scan(options, saved)
    await scan.begin()
    return scan
  }

  private async begin(): Promise<void> {
    const { clock, config } = this.options
    await this.report()
    this.every(TICK_MS, () => {
      this.tick()
    })
    this.every(CHECK_AFTER_MS, () => {
      if (this.doubts.size === 0) return
      this.feed.refresh([...this.doubts])
      this.doubts.clear()
    })
    this.every(SAVE_EVERY_MS, () => {
      this.inTurn("save", async () => this.save())
    })
    this.every(STATUS_EVERY_MS, () => {
      this.inTurn("status", async () => this.report())
    })
    this.every(EXCHANGE_EVERY_MS, () => void this.askExchange())
    this.every(RESULTS_EVERY_MS, () => void this.askResults())
    this.feed.start()
    const list = async (): Promise<void> => {
      const isFine = await this.list()
      if (this.isStopped) return
      this.stops.push(
        clock.after(isFine ? config.listEveryMs : RETRY_MS, () => void list())
      )
    }
    void list()
  }

  async stop(): Promise<void> {
    if (this.isStopped) return
    this.isStopped = true
    for (const stop of this.stops) stop()
    const now = this.options.clock.now()
    this.countWatched(now)
    // Before the connection goes: its end would count as a book that went wrong.
    this.gaps.stop(now)
    this.feed.stop()
    this.inTurn("save", async () => this.save(true))
    this.inTurn("status", async () => this.report("off"))
    await this.work
  }

  /** How it stands, as it is written down for the Lab and the shepherd. */
  status(state?: ScanStatus["state"]): ScanStatus {
    const now = this.options.clock.now()
    const { listed, lines, gaps } = this
    const counts = { sure: 0, nearly_sure: 0, unconfirmed: 0 }
    for (const { rules } of lines.values()) counts[rules.inside.certainty]++
    const problem = this.feed.problem ?? [...this.problems.values()][0] ?? null
    return {
      run: this.run,
      startedTs: this.startedTs,
      ts: now,
      state:
        state ??
        (problem === null
          ? gaps.bookCount > 0
            ? "watching"
            : "starting"
          : "trouble"),
      problem,
      books: { wanted: listed.wanted, known: gaps.bookCount },
      leftOut: {
        overLimit: listed.overLimit,
        noRelation: listed.unread,
        sealed: listed.skipped.sealed,
        fees: listed.skipped.fees,
      },
      lines: counts,
      series: listed.series,
      listedTs: listed.ts,
      load: {
        ...this.meter.read(this.feed.messages, now),
        delayMs: this.feed.delayMs,
      },
      open: gaps.openGaps
        .sort((a, b) => b.profit - a.profit)
        .slice(0, OPEN_SHOWN),
    }
  }

  private every(ms: number, run: () => void): void {
    this.stops.push(this.options.clock.every(ms, run))
  }

  private prove(): void {
    const { provenTs } = this.feed
    // Kalshi's clock can be a little ahead of ours. Nothing is known of the future.
    if (provenTs !== null)
      this.gaps.proven(Math.min(provenTs, this.options.clock.now()))
  }

  private pause(ticker: string, isPaused: boolean): void {
    const now = this.options.clock.now()
    if (isPaused) this.pausedTs.set(ticker, now)
    else this.pausedTs.delete(ticker)
    this.gaps.pause([ticker], isPaused, now)
  }

  private tick(): void {
    const now = this.options.clock.now()
    for (const [ticker, closeTs] of this.ends)
      if (closeTs <= now) {
        this.ends.delete(ticker)
        this.pause(ticker, true)
      }
    this.feed.tick(now)
    this.prove()
    this.gaps.tick(now)
  }

  /** Time counts as watched while the connection is open and books are known. */
  private countWatched(now: number): void {
    const ms = now - this.watchedTs
    this.watchedTs = now
    if (this.feed.provenTs !== null && this.gaps.bookCount > 0)
      this.keeper.watched(ms, now)
  }

  private async list(): Promise<boolean> {
    const { rest, clock, config, log } = this.options
    const askedTs = clock.now()
    try {
      const series = await readSeries(rest)
      const { events, skipped } = await readOpen(
        rest,
        series,
        () =>
          new Promise((go) => {
            clock.after(config.pageEveryMs, go)
          })
      )
      if (this.isStopped) return true
      const now = clock.now()
      const { lines, leftOut } = linesFrom(
        events.map((event) => ({
          ...event,
          markets: event.markets.filter(({ closeTs }) => closeTs > now),
        }))
      )
      const choice = chooseLines(lines, config.limits)
      const before = this.lines
      this.lines = new Map(
        choice.lines.map(({ line }) => {
          const old = before.get(line.rules.id)
          return [line.rules.id, old && isSameLine(old, line) ? old : line]
        })
      )
      // The list has only contracts that trade. So one that it still has goes on, also when the
      // news of that was missed. One that it has no more is on no line, and the news of every
      // contract on Kalshi comes here, so what is not forgotten would fill the memory.
      for (const [ticker, ts] of this.pausedTs)
        if (ts < askedTs) this.pause(ticker, false)
      this.gaps.setLines([...this.lines.values()], now)
      const tickers = this.gaps.tickers()
      this.feed.want(tickers)
      this.listed = {
        ts: now,
        skipped,
        wanted: tickers.length,
        overLimit: choice.overLimit,
        unread: leftOut.unread + leftOut.alone + skipped.unread,
        series: new Set(
          [...this.lines.values()].flatMap(({ contracts }) =>
            contracts.map((contract) => contract.series)
          )
        ).size,
      }
      this.problems.delete("list")
      log(
        "info",
        `Watching ${String(tickers.length)} books on ${String(this.lines.size)} lines. ${String(choice.overLimit)} more are over the limit.`
      )
      return true
    } catch (error) {
      this.fail("list", "The list of open contracts could not be read", error)
      return false
    }
  }

  private async askExchange(): Promise<void> {
    try {
      const body = await this.options.rest.read("/exchange/status")
      const isTrading = optional(readFlag, body, "trading_active") ?? true
      this.gaps.halt(!isTrading, this.options.clock.now())
      this.problems.delete("exchange")
    } catch (error) {
      this.fail("exchange", "Kalshi did not say whether trading is on", error)
    }
  }

  /** The news is missed while the process is down, so what should be known by now is asked for. */
  private async askResults(): Promise<void> {
    const now = this.options.clock.now()
    const late = new Set(
      this.gaps
        .awaited()
        .filter(({ payTs }) => now - payTs > RESULT_AFTER_MS)
        // The newest first: some of a game that was put off for weeks must not hold up the rest.
        .sort((a, b) => b.payTs - a.payTs)
        .map(({ ticker }) => ticker)
    )
    if (late.size === 0) return
    try {
      const body = await this.options.rest.read("/markets", {
        query: {
          tickers: [...late].slice(0, MOST_ASKED).join(","),
          limit: MOST_ASKED,
        },
      })
      for (const row of readRows(body, "markets")) {
        const paid = optional(readPrice, row, "settlement_value_dollars")
        if (
          paid !== null &&
          /^(?:determined|finalized|settled)$/.test(String(row.status))
        )
          this.gaps.paid(readText(row, "ticker"), paid)
      }
      this.problems.delete("results")
    } catch (error) {
      this.fail(
        "results",
        "The results of ended contracts could not be read",
        error
      )
    }
  }

  private async save(isLast = false): Promise<void> {
    const now = this.options.clock.now()
    if (!isLast) this.countWatched(now)
    await this.keeper.save(this.gaps.paperState(), now, isLast)
  }

  private async report(state?: ScanStatus["state"]): Promise<void> {
    await scanStatus.save(this.options.store, this.status(state))
  }

  /** One write after the other. One that fails is made good by the next. */
  private inTurn(what: string, run: () => Promise<void>): void {
    this.work = this.work.then(run).then(
      () => {
        this.problems.delete(what)
      },
      (error: unknown) => {
        this.fail(what, "What was found could not be saved", error)
      }
    )
  }

  private fail(what: string, words: string, error: unknown): void {
    const problem = `${words}: ${reasonOf(error)}`
    if (!this.problems.has(what)) this.options.log("warn", problem)
    this.problems.set(what, problem)
  }
}

/** Whether the contracts, their rules and their fees are still the same, so that the gaps on a line go on. */
function isSameLine(a: Line, b: Line): boolean {
  return (
    JSON.stringify([a.rules, a.contracts.map(lasting)]) ===
    JSON.stringify([b.rules, b.contracts.map(lasting)])
  )
}

const lasting = (contract: Line["contracts"][number]): unknown => ({
  ...contract,
  // Kalshi moves its guess of when it will pay. That changes nothing about what it pays.
  payTs: 0,
})
