import { memoryStore } from "@ktrader/db/blob"
import {
  loadScanDays,
  readScanLog,
  scanPaper,
  scanStatus,
} from "@ktrader/db/gap-scan"
import { ScriptLine } from "@ktrader/kalshi/testing/script-line"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { credentialsFrom } from "@ktrader/kalshi/sign"
import type { Row } from "@ktrader/kalshi/wire"
import { generateKeyPairSync } from "node:crypto"
import { describe, expect, it } from "vitest"

import { Scan } from "./scan"
import { START } from "./testing"

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
})
const credentials = credentialsFrom("a-key", privateKey)
if (!credentials) throw new Error("no key")

const LOW = "KXETHD-27JAN0417-T2999.99"
const HIGH = "KXETHD-27JAN0417-T3099.99"

const level = (ticker: string, floor: number): Row => ({
  ticker,
  status: "active",
  rules_primary: `If the simple average of the sixty seconds of CF Benchmarks' Ethereum Real-Time Index (ERTI) before 5 PM EST is above ${String(floor)} at 5 PM EST on Jan 4, 2027, then the market resolves to Yes.`,
  rules_secondary: "",
  strike_type: "greater",
  floor_strike: floor,
  open_time: "2027-01-04T11:00:00Z",
  close_time: "2027-01-04T22:00:00Z",
  expected_expiration_time: "2027-01-04T22:05:00Z",
  volume_24h_fp: "100.00",
})

const sealed: Row = {
  ticker: "KXBTC15M-27JAN041715-15",
  status: "active",
  rules_primary: "sealed",
  open_time: "2027-01-04T22:00:00Z",
  close_time: "2027-01-04T22:15:00Z",
}

const TERMS = "https://assets.kalshi.com/contract_terms"

/** A scanner on a made-up Kalshi with two levels of Ether. */
class Stage {
  readonly clock = new StepClock(START)
  readonly line = new ScriptLine()
  readonly store = memoryStore()
  readonly logged: string[] = []
  readonly answers: Record<string, Row> = {
    "/series": {
      series: [
        {
          ticker: "KXETHD",
          fee_type: "quadratic",
          fee_multiplier: 1,
          contract_terms_url: `${TERMS}/ETH.pdf`,
        },
        {
          ticker: "KXBTC15M",
          fee_type: "quadratic",
          fee_multiplier: 1,
          contract_terms_url: `${TERMS}/CRYPTO15M.pdf`,
        },
      ],
    },
    "/events": {
      cursor: "",
      events: [
        {
          event_ticker: "KXETHD-27JAN0417",
          series_ticker: "KXETHD",
          mutually_exclusive: false,
          markets: [level(LOW, 2_999.99), level(HIGH, 3_099.99)],
        },
        {
          event_ticker: "KXBTC15M-27JAN041715",
          series_ticker: "KXBTC15M",
          markets: [sealed],
        },
      ],
    },
    "/exchange/status": { trading_active: true, exchange_active: true },
    "/markets": { markets: [] },
  }
  private seq = 0

  async start(): Promise<Scan> {
    if (!credentials) throw new Error("no key")
    const scan = await Scan.start({
      config: {
        credentials,
        limits: { books: 100, guesses: 10 },
        listEveryMs: 600_000,
        pageEveryMs: 0,
      },
      rest: {
        read: async (path: string) => {
          const answer = this.answers[path]
          return answer
            ? Promise.resolve(answer)
            : Promise.reject(new Error(`nothing at ${path}`))
        },
      },
      store: this.store,
      clock: { now: this.clock.now, ...this.clock.timers },
      log: (_, message) => this.logged.push(message),
      socketUrl: "wss://kalshi.example/ws",
      dial: this.line.dial,
    })
    this.line.open()
    await this.pass(200)
    return scan
  }

  /** Time passes, and Kalshi answers every ping and every command. */
  async pass(ms: number, isHeard = true): Promise<void> {
    const until = this.clock.now() + ms
    while (this.clock.now() < until) {
      this.clock.runUntil(Math.min(until, this.clock.now() + 50))
      if (isHeard) {
        this.answer()
        this.line.pong()
        this.line.ping()
      }
      // What waits for a store or a list goes on.
      for (let i = 0; i < 20; i++) await Promise.resolve()
      await new Promise((go) => setImmediate(go))
    }
  }

  private answered = 0
  private answer(): void {
    for (const sent of this.line.sent.slice(this.answered)) {
      this.answered++
      const { channels, action, market_tickers } = sent.params as {
        channels?: string[]
        action?: string
        market_tickers?: string[]
      }
      if (channels?.[0] !== undefined)
        this.line.hear({
          id: sent.id,
          type: "subscribed",
          msg: {
            channel: channels[0],
            sid: channels[0] === "orderbook_delta" ? 1 : 2,
          },
        })
      if (action === "get_snapshot")
        for (const ticker of market_tickers ?? []) this.sendBook(ticker)
    }
  }

  readonly books = new Map<string, { bid: string; ask: string; qty: string }>()

  sendBook(ticker: string): void {
    const { bid, ask, qty } = this.books.get(ticker) ?? {
      bid: "0.0100",
      ask: "0.9900",
      qty: "1.00",
    }
    this.line.hear({
      type: "orderbook_snapshot",
      sid: 1,
      seq: ++this.seq,
      msg: {
        market_ticker: ticker,
        yes_dollars_fp: [[bid, qty]],
        no_dollars_fp: [[ask, qty]],
      },
    })
  }

  news(msg: Row): void {
    this.line.hear({
      type: "market_lifecycle_v2",
      sid: 2,
      seq: ++this.newsSeq,
      msg,
    })
  }
  private newsSeq = 0
}

/** Above 2,999.99 for 40 cents although above 3,099.99 is bid at 55: YES and NO cost 85 and pay a dollar. */
function gapOn(stage: Stage): void {
  stage.books.set(LOW, { bid: "0.3800", ask: "0.4000", qty: "50.00" })
  stage.books.set(HIGH, { bid: "0.5500", ask: "0.5700", qty: "20.00" })
  stage.sendBook(LOW)
  stage.sendBook(HIGH)
}

describe("the scanner at work", () => {
  it("finds a gap, tries it on paper and writes both down", async () => {
    const stage = new Stage()
    const scan = await stage.start()
    gapOn(stage)
    await stage.pass(5_000)

    expect(scan.status()).toMatchObject({
      state: "watching",
      books: { wanted: 2, known: 2 },
      leftOut: { sealed: 1, fees: 0, overLimit: 0 },
      lines: { sure: 1, nearly_sure: 0, unconfirmed: 0 },
      open: [
        { relation: "order", certainty: "sure", qty: 2_000, isConfirmed: true },
      ],
    })

    await scan.stop()
    const [day] = await loadScanDays(stage.store)
    expect(day).toMatchObject({
      day: "2027-01-04",
      gaps: { "order/sure": { gaps: 1, closed: 1 } },
      tries: {
        "sure/bot/100": { tries: 1, ends: { full: 1 } },
        "sure/slow/1000": { tries: 1, ends: { full: 1 } },
      },
    })
    const [log] = await readScanLog(stage.store, "2027-01-04", 5)
    expect(log?.gaps).toHaveLength(1)
    expect(log?.gaps[0]?.ending?.why).toBe("stopped")
    expect(log?.tries).toHaveLength(4)
    expect((await scanStatus.load(stage.store)).value?.state).toBe("off")
  })

  it("asks for no book of a sealed series", async () => {
    const stage = new Stage()
    await stage.start()
    await stage.pass(1_000)
    expect(JSON.stringify(stage.line.sent)).toContain(LOW)
    expect(JSON.stringify(stage.line.sent)).not.toContain("KXBTC15M")
  })

  it("closes a gap when Kalshi is not heard any more", async () => {
    const stage = new Stage()
    const scan = await stage.start()
    gapOn(stage)
    await stage.pass(500)
    expect(scan.status().open).toHaveLength(1)
    await stage.pass(2_000, false)
    expect(scan.status().open).toHaveLength(0)
    await scan.stop()
    const [log] = await readScanLog(stage.store, "2027-01-04", 5)
    expect(log?.gaps[0]?.ending?.why).toBe("stale")
  })

  it("closes a gap when a contract ends early", async () => {
    const stage = new Stage()
    const scan = await stage.start()
    gapOn(stage)
    await stage.pass(500)
    stage.news({
      event_type: "close_date_updated",
      market_ticker: HIGH,
      close_ts: Math.floor(stage.clock.now() / 1_000),
    })
    await stage.pass(1_500)
    expect(scan.status().open).toHaveLength(0)
    await scan.stop()
    const [log] = await readScanLog(stage.store, "2027-01-04", 5)
    expect(log?.gaps[0]?.ending).toEqual({ why: "paused", ticker: HIGH })
  })

  it("goes on with a paused contract once the list has it again, when the news of that was missed", async () => {
    const stage = new Stage()
    const scan = await stage.start()
    stage.news({ event_type: "deactivated", market_ticker: HIGH })
    await stage.pass(100)
    gapOn(stage)
    await stage.pass(500)
    expect(scan.status().open).toHaveLength(0)
    await stage.pass(10 * 60_000)
    gapOn(stage)
    await stage.pass(500)
    expect(scan.status().open).toHaveLength(1)
    await scan.stop()
  }, 60_000)

  it("goes on after a restart: it still waits for the results of its tries", async () => {
    const stage = new Stage()
    const before = await stage.start()
    gapOn(stage)
    await stage.pass(5_000)
    await before.stop()
    expect((await scanPaper.load(stage.store)).value?.waiting).toHaveLength(4)

    stage.answers["/markets"] = {
      markets: [LOW, HIGH].map((ticker) => ({
        ticker,
        status: "finalized",
        settlement_value_dollars: ticker === LOW ? "1.0000" : "0.0000",
      })),
    }
    stage.clock.runUntil(Date.UTC(2027, 0, 5))
    const scan = await stage.start()
    await stage.pass(11 * 60_000)
    await scan.stop()
    expect((await scanPaper.load(stage.store)).value?.waiting).toEqual([])
    const days = await loadScanDays(stage.store)
    // Between the two levels both legs pay. It counts for the day on which the gap was seen.
    expect(days[0]?.tries["sure/bot/100"]).toMatchObject({ settled: 1 })
    expect(days[0]?.tries["sure/bot/100"]?.setsPaid).toBeGreaterThan(
      days[0]?.tries["sure/bot/100"]?.setsProfit ?? Infinity
    )
  }, 60_000)

  it("says so when the list cannot be read, and tries again", async () => {
    const stage = new Stage()
    const list = stage.answers["/events"]
    delete stage.answers["/events"]
    const scan = await stage.start()
    await stage.pass(1_000)
    expect(scan.status()).toMatchObject({
      state: "trouble",
      problem:
        "The list of open contracts could not be read: nothing at /events",
    })
    if (list) stage.answers["/events"] = list
    await stage.pass(61_000)
    expect(scan.status()).toMatchObject({ problem: null })
    await scan.stop()
  })
})
