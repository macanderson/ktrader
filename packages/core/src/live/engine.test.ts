import { describe, expect, it } from "vitest"
import type { Alert, Desk } from "../desk"
import { feePerContract } from "../fees"
import { market, OPEN, print } from "../flow/testing"
import { FEATURES } from "../learning/features"
import { learnedWith } from "../learning/testing"
import { combine, trustAt } from "../learning/trust"
import { impliedOdds } from "../market"
import type { MarketSpec, Print, Quote } from "../market"
import type { CalendarEvent } from "../news"
import { fairValue } from "../pricing/fair-value"
import { modelOn } from "../pricing/nightly"
import type { ModelNight, NightlyNumbers } from "../pricing/nightly"
import {
  addReading,
  createWindow,
  forecastAverage,
} from "../pricing/settlement"
import { createVolatility, returnVariance } from "../pricing/volatility"
import type { MinuteClose } from "../pricing/volatility"
import { BITCOIN_MODEL, modelOf } from "../pricing/volatility-coins"
import type { CoinModel } from "../pricing/volatility-coins"
import type { CompleteFrom, LiveEvent, TradesReadAt } from "../stream"
import { createScenario } from "../testing/scenario"
import { CONTRACT, DOLLAR, qtyFromContracts } from "../units"
import { createEngine } from "./engine"
import type { Engine, EngineInputs } from "./engine"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/** Moments in seconds since the window opened. It closes at 900. */
const at = (seconds: number): number => OPEN + seconds * SECOND
const window = market()
const nextWindow = market({
  ticker: "KXBTC15M-26DEC281030-30",
  openTs: at(900),
  closeTs: at(1_800),
  floorStrike: null,
  status: "unopened",
})

const hello = (seconds: number): LiveEvent => ({
  type: "hello",
  mode: "socket",
  now: at(seconds),
  lifetimeMs: 290_000,
})
const markets = (...specs: MarketSpec[]): LiveEvent => ({
  type: "markets",
  markets: specs,
})
const tick = (
  seconds: number,
  value: number,
  source: "official" | "estimate" = "official",
  venues?: number
): LiveEvent => ({
  type: "index",
  tick: { ts: at(seconds), value, source, venues },
})
/** Best prices in cents. */
const quote = (
  seconds: number,
  bid: number | null,
  ask: number | null,
  over: Partial<Quote> = {}
): LiveEvent => ({
  type: "quotes",
  quotes: [
    {
      ticker: window.ticker,
      ts: at(seconds),
      bid: bid && bid * 100,
      bidQty: 1_000_000,
      ask: ask && ask * 100,
      askQty: 1_000_000,
      last: null,
      ...over,
    },
  ],
})
const trades = (
  prints: Print[],
  completeFrom?: CompleteFrom,
  readAt?: TradesReadAt
): LiveEvent => ({ type: "prints", prints, completeFrom, readAt })

/** Two days in which Bitcoin went up and down by $30 every minute, ending at $50,000. */
const history = (until = OPEN, minutes = 2_880) =>
  Array.from({ length: minutes }, (_, i) => ({
    ts: until - (minutes - 1 - i) * MINUTE,
    close: (minutes - 1 - i) % 2 === 0 ? 50_000 : 50_030,
  }))

/** Our own odds have earned half of the say. */
const proven = { learned: { KXBTC15M: learnedWith(0.5, 0.02, OPEN) } }

function start(over: Partial<EngineInputs> = {}): Engine {
  return createEngine({
    closes: history(),
    learned: {},
    events: [],
    settings: { bankroll: 1_000 * DOLLAR, risk: "standard" },
    ...over,
  })
}

function play(engine: Engine, ...events: LiveEvent[]): void {
  events.forEach((event) => engine.push(event))
}

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

const current = (desk: Desk) => {
  if (!desk.current) throw new Error("no window is open")
  return desk.current
}
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0)
const kinds = (alerts: readonly Alert[]) => alerts.map(({ kind }) => kind)

describe("Bitcoin and the odds", () => {
  it("prices the window from its strike, the newest reading and the volatility", () => {
    const engine = start()
    play(engine, hello(200), markets(window), tick(200, 50_060))
    const { desk } = engine.read(at(200.4))

    const volatility = createVolatility(history())
    const reading = { ts: at(200), value: 50_060, source: "official" } as const
    const forecast =
      volatility &&
      forecastAverage(
        addReading(createWindow(window.closeTs), reading),
        volatility
      )
    const fair = forecast && fairValue(window, forecast)
    expect(current(desk).fair).toEqual(fair)
    // $60 above the strike with $100 to $150 of movement left.
    expect(current(desk).fair?.yes).toBeGreaterThan(0.6)
    expect(current(desk).fair?.yes).toBeLessThan(0.75)
    expect(desk).toMatchObject({
      ts: at(200.4),
      mode: "socket",
      index: { ts: at(200), value: 50_060, source: "official" },
      next: null,
      hours: [],
    })
    expect(desk.index?.sd15m).toBeGreaterThan(80)
    expect(desk.index?.sd15m).toBeLessThan(200)
  })

  it("lets the official index win, whichever comes last", () => {
    const engine = start()
    play(engine, hello(200), markets(window))
    play(engine, tick(200, 50_060), tick(200.5, 50_900, "estimate"))
    expect(engine.read(at(201)).desk.index).toMatchObject({
      value: 50_060,
      source: "official",
    })
    // Once the official one is too old for a trade, the estimate has to do.
    play(engine, tick(205, 50_905, "estimate"))
    const { desk } = engine.read(at(205))
    expect(desk.index).toMatchObject({ value: 50_905, source: "estimate" })
    play(engine, tick(206, 50_061), tick(206.5, 50_910, "estimate"))
    expect(engine.read(at(207)).desk.index?.value).toBe(50_061)
  })

  it("goes on with our own estimate as soon as the official index is too old for a trade", () => {
    const engine = start(proven)
    play(engine, hello(0), markets(window))
    play(engine, ...range(1, 194).map((s) => tick(s, 50_300)))
    // The official index stops after second 200. Our own estimate comes half a second after every second.
    for (let half = 390; half <= 420; half++) {
      const seconds = half / 2
      if (half % 2 === 0 && seconds <= 200) play(engine, tick(seconds, 50_300))
      if (half % 2 === 1) play(engine, tick(seconds, 50_305, "estimate", 2))
      play(engine, quote(seconds, 60, 61))
      const { desk } = engine.read(at(seconds))
      expect(current(desk).score.verdict.kind, `second ${seconds}`).toBe(
        "trade"
      )
      expect(desk.index?.source, `second ${seconds}`).toBe(
        seconds <= 202 ? "official" : "estimate"
      )
    }
  })

  it("measures moves against a minute and an hour ago", () => {
    const engine = start()
    play(engine, hello(100), markets(window), tick(100, 50_100))
    // Nobody watched a minute ago. For an hour ago there is the history: 50,030.
    expect(engine.read(at(100)).desk.index).toMatchObject({
      change1m: null,
      change1h: 70,
    })
    play(engine, tick(160, 50_145))
    expect(engine.read(at(160)).desk.index?.change1m).toBe(45)
  })

  it("shows no odds without history, and catches up once there is some", () => {
    const engine = start({ closes: [] })
    play(engine, hello(0), markets(window))
    play(
      engine,
      ...range(0, 100).map((s) => tick(s, 50_050)),
      quote(100, 50, 51)
    )
    const { desk } = engine.read(at(100))
    expect(desk.index).toMatchObject({ value: 50_050, sd15m: null })
    expect(current(desk)).toMatchObject({
      fair: null,
      score: {
        model: null,
        market: 0.505,
        blended: null,
        modelWeight: 0,
        edgeYes: null,
        verdict: { kind: "wait", reason: "stale_data" },
      },
    })
    expect(current(desk).path).toHaveLength(101)
    expect(current(desk).path.every(({ model }) => model === null)).toBe(true)
    expect(engine.features(window.ticker, at(100))).toBeNull()

    engine.update({ closes: history() })
    const { path, fair } = current(engine.read(at(100)).desk)
    expect(path).toHaveLength(101)
    expect(path.every(({ model }) => model !== null && model > 0.5)).toBe(true)
    expect(path.at(-1)?.model).toBe(fair?.yes)
  })

  it("waits for a missing strike", () => {
    const engine = start()
    const unknown = { ...window, floorStrike: null }
    play(engine, hello(0), markets(unknown), tick(1, 50_000), quote(1, 50, 51))
    const { desk, alerts } = engine.read(at(1))
    expect(current(desk)).toMatchObject({
      spec: { floorStrike: null },
      fair: null,
      score: { model: null, blended: null, market: 0.505 },
    })
    expect(alerts).toEqual([])
    play(engine, markets(window), tick(3, 50_000), quote(3, 50, 51))
    const later = current(engine.read(at(3)).desk)
    expect(later.fair?.yes).toBeCloseTo(0.5, 2)
    // What was drawn before the strike was known stays without odds.
    expect(later.path.map(({ model }) => model)).toEqual([
      null,
      null,
      later.fair?.yes,
    ])
  })

  it("shows no price and no odds while the index is gone, and draws the hole", () => {
    const engine = start(proven)
    play(engine, hello(0), markets(window))
    play(
      engine,
      ...range(1, 200).map((s) => tick(s, 50_300)),
      quote(200, 60, 61)
    )
    expect(current(engine.read(at(200)).desk).score.verdict.kind).toBe("trade")

    // Four seconds are too old for a trade, sixteen too old to show.
    play(engine, quote(204, 60, 61))
    const late = engine.read(at(204)).desk
    expect(late.index?.ts).toBe(at(200))
    expect(current(late).score.verdict).toEqual({
      kind: "wait",
      reason: "stale_data",
    })
    play(engine, quote(216, 60, 61))
    const gone = engine.read(at(216)).desk
    expect(gone.index).toBeNull()
    expect(current(gone)).toMatchObject({ fair: null, score: { model: null } })

    play(engine, tick(260, 50_310), quote(260, 60, 61))
    const back = engine.read(at(260)).desk
    // A minute earlier there was a reading. Half a minute earlier there was none.
    expect(back.index?.change1m).toBe(10)
    expect(
      current(back)
        .path.map(({ ts }) => ts)
        .slice(-2)
    ).toEqual([at(200), at(260)])
  })
})

describe("another coin", () => {
  /** Two days in which Ether went up and down by $2 every minute, ending at $3,000. */
  const etherHistory = history().map((minute) => ({
    ...minute,
    close: minute.close === 50_000 ? 3_000 : 3_002,
  }))
  const ether = market({
    ticker: "KXETH15M-26DEC281015-15",
    coin: "ETH",
    floorStrike: 3_000,
  })
  const etherQuote = (seconds: number): LiveEvent =>
    quote(seconds, 60, 61, { ticker: ether.ticker })
  /** A reading of another coin's index than Bitcoin's names its coin. */
  const tickOf = (coin: string, seconds: number, value: number): LiveEvent => ({
    type: "index",
    tick: { ts: at(seconds), value, source: "official" },
    coin,
  })

  function numbersOf(coin: string): CoinModel {
    const model = modelOf(coin)
    if (!model) throw new Error(`${coin} has no numbers`)
    return model
  }

  /** The odds after one official reading at second 200, from the pieces the engine uses. Without `model`: Bitcoin's numbers. */
  function oddsOf(
    spec: MarketSpec,
    closes: readonly MinuteClose[],
    value: number,
    model?: CoinModel
  ) {
    const volatility = model
      ? createVolatility(closes, model)
      : createVolatility(closes)
    const reading = { ts: at(200), value, source: "official" } as const
    const forecast =
      volatility &&
      forecastAverage(
        addReading(createWindow(spec.closeTs), reading),
        volatility
      )
    return { volatility, fair: forecast && fairValue(spec, forecast) }
  }

  it("prices a window of Ether with Ether's numbers", () => {
    const engine = start({ coin: "ETH", closes: etherHistory })
    play(engine, hello(200), markets(ether), tickOf("ETH", 200, 3_004))
    const { desk } = engine.read(at(200.5))

    const own = oddsOf(ether, etherHistory, 3_004, numbersOf("ETH"))
    expect(own.fair?.yes).toBeGreaterThan(0.6)
    expect(current(desk).fair).toEqual(own.fair)
    expect(desk.index?.sd15m).toBe(
      own.volatility &&
        3_004 *
          Math.sqrt(returnVariance(own.volatility, at(200), at(200 + 900)))
    )
    // Bitcoin's numbers expect other moves at this hour, and so other odds.
    const bitcoins = oddsOf(ether, etherHistory, 3_004)
    expect(
      Math.abs((bitcoins.fair?.yes ?? NaN) - (own.fair?.yes ?? NaN))
    ).toBeGreaterThan(0.001)
  })

  it("trades Ether on Ether's odds once results have backed them", () => {
    const learned = { KXETH15M: learnedWith(0.5, 0.02, OPEN) }
    const engine = start({ coin: "ETH", closes: etherHistory, learned })
    play(
      engine,
      hello(200),
      markets(ether),
      tickOf("ETH", 200, 3_020),
      etherQuote(200)
    )
    const { score, fair } = current(engine.read(at(200)).desk)
    expect(fair).toEqual(
      oddsOf(ether, etherHistory, 3_020, numbersOf("ETH")).fair
    )
    expect(score.verdict).toMatchObject({ kind: "trade", side: "yes" })
    expect(engine.view(ether.ticker, at(200))?.model).toBe(fair?.yes)
    expect(engine.features(ether.ticker, at(200))).toHaveLength(FEATURES.length)
  })

  it("is a Bitcoin engine whether Bitcoin is named or not", () => {
    const [named, plain] = [start({ ...proven, coin: "BTC" }), start(proven)]
    for (const engine of [named, plain])
      play(
        engine,
        hello(200),
        markets(window),
        tick(200, 50_300),
        quote(200, 60, 61)
      )
    expect(current(plain.read(at(200)).desk).score.verdict.kind).toBe("trade")
    expect(named.read(at(200))).toEqual(plain.read(at(200)))
  })

  it("follows the price of a coin without numbers, and has no odds for it", () => {
    const unknown = market({ ticker: "KXNOPE15M-26DEC281015-15", coin: "NOPE" })
    const learned = { KXNOPE15M: learnedWith(0.5, 0.02, OPEN) }
    const engine = start({ coin: "NOPE", learned })
    play(engine, hello(0), markets(unknown))
    play(
      engine,
      ...range(0, 200).map((s) => tickOf("NOPE", s, 50_300)),
      quote(200, 60, 61, { ticker: unknown.ticker })
    )
    const { desk } = engine.read(at(200))
    expect(desk.index).toMatchObject({
      value: 50_300,
      change1m: 0,
      sd15m: null,
    })
    expect(current(desk)).toMatchObject({
      fair: null,
      score: { model: null, market: 0.605, blended: null },
    })
    // The reason names the cause. "Old price" would look like something that passes.
    expect(current(desk).score.verdict).toEqual({
      kind: "wait",
      reason: "no_model",
    })
    expect(current(desk).path).toHaveLength(201)
    expect(current(desk).path.every(({ model }) => model === null)).toBe(true)
    expect(engine.view(unknown.ticker, at(200))).toMatchObject({
      model: null,
      blended: null,
      lastWindowSd: null,
    })
    expect(engine.features(unknown.ticker, at(200))).toBeNull()
  })

  it("has no odds for a market of an unknown kind, however good the price of Bitcoin is", () => {
    const unknown = market({ ticker: "KXOIL-26DEC2815-B71", kind: "other" })
    const engine = start(proven)
    play(
      engine,
      hello(200),
      markets(window, unknown),
      tick(200, 50_300),
      quote(200, 60, 61),
      quote(200, 60, 61, { ticker: unknown.ticker })
    )
    const { desk } = engine.read(at(200))
    expect(current(desk).score.verdict.kind).toBe("trade")
    expect(engine.view(unknown.ticker, at(200))).toMatchObject({ model: null })
    expect(engine.features(unknown.ticker, at(200))).toBeNull()
  })

  it("drops a reading of another coin's index, and takes its own", () => {
    // Bitcoin's engine hears a reading that says it is Ether's.
    const bitcoins = start()
    play(bitcoins, hello(200), markets(window), tickOf("ETH", 200, 50_300))
    expect(bitcoins.read(at(200)).desk.index).toBeNull()
    // Ether's engine hears one that names no coin: that is Bitcoin's.
    const ethers = start({ coin: "ETH", closes: etherHistory })
    play(ethers, hello(200), markets(ether), tick(200, 3_004))
    expect(ethers.read(at(200)).desk.index).toBeNull()
    expect(ethers.view(ether.ticker, at(200))?.model ?? null).toBeNull()

    play(bitcoins, tick(201, 50_300))
    play(ethers, tickOf("ETH", 201, 3_004))
    expect(bitcoins.read(at(201)).desk.index?.value).toBe(50_300)
    expect(ethers.read(at(201)).desk.index?.value).toBe(3_004)
    expect(ethers.view(ether.ticker, at(201))?.model).toBeGreaterThan(0.5)
  })

  it("has no odds for a market about another coin than its own", () => {
    // An engine follows one index. Bitcoin's says nothing about Ether, even where the strike would fit.
    const other = market({ ticker: ether.ticker, coin: "ETH" })
    expect(other.floorStrike).toBe(window.floorStrike)
    const learned = { ...proven.learned, KXETH15M: proven.learned.KXBTC15M }
    const engine = start({ learned })
    play(engine, hello(200), markets(window, other), tick(200, 50_300))
    play(engine, quote(200, 60, 61), etherQuote(200))
    expect(engine.view(window.ticker, at(200))?.model).toBeGreaterThan(0.8)
    expect(engine.view(other.ticker, at(200))).toMatchObject({
      bid: 6_000,
      model: null,
      blended: null,
    })
    expect(engine.features(other.ticker, at(200))).toBeNull()
    // The other way round: Ether's engine has nothing to say about a Bitcoin market.
    const ethers = start({ coin: "ETH", learned })
    play(ethers, hello(200), markets(other, window), tickOf("ETH", 200, 50_300))
    play(ethers, quote(200, 60, 61), etherQuote(200))
    expect(ethers.view(other.ticker, at(200))?.model).toBeGreaterThan(0.8)
    expect(ethers.view(window.ticker, at(200))?.model).toBeNull()
  })
})

describe("prices and verdicts", () => {
  /** Bitcoin $300 above the strike, and Kalshi still at 60¢. */
  function cheap(over: Partial<EngineInputs> = {}): Engine {
    const engine = start({ ...proven, ...over })
    play(engine, hello(200), markets(window))
    play(engine, tick(200, 50_300, "official"), quote(200, 60, 61))
    return engine
  }
  const verdictAt = (engine: Engine, seconds: number) =>
    current(engine.read(at(seconds)).desk).score.verdict

  it("calls a trade only when results have backed our own odds", () => {
    expect(verdictAt(cheap(), 200)).toMatchObject({
      kind: "trade",
      side: "yes",
      price: 6_100,
    })
    const unproven = { kind: "wait", reason: "unproven" }
    // Without them Kalshi's price is all there is, and nothing is cheap at its own price.
    const alone = cheap({ learned: {} })
    expect(verdictAt(alone, 200)).toEqual(unproven)
    expect(current(alone.read(at(200)).desk).score).toMatchObject({
      market: 0.605,
      blended: 0.605,
      modelWeight: 0,
    })
    const other = { KXBTCD: learnedWith(0.5, 0.02, OPEN) }
    expect(verdictAt(cheap({ learned: other }), 200)).toEqual(unproven)
  })

  it("plans ahead for a contract with and without results behind our odds", () => {
    const backed = current(cheap().read(at(200)).desk)
    const { verdict } = backed.score
    expect(backed.plan).toMatchObject({
      finish: "yes",
      side: "yes",
      odds: backed.score.blended,
      edge: backed.score.edgeYes,
      proven: true,
    })
    expect(verdict.kind === "trade" && verdict.maxPrice).toBe(
      backed.plan?.buyUpTo
    )
    // Alone, the blend is Kalshi's price. The plan then says what ktrader itself thinks.
    const alone = current(cheap({ learned: {} }).read(at(200)).desk)
    expect(alone.plan).toMatchObject({
      side: "yes",
      odds: alone.fair?.yes,
      proven: false,
    })
    // Kalshi says 60.5¢. The price to buy at stays below that until results back our odds.
    expect(alone.plan?.buyUpTo).toBeGreaterThan(5_000)
    expect(alone.plan?.buyUpTo).toBeLessThan(6_000)
    expect(alone.score.verdict.kind).toBe("wait")
  })

  it("does not turn its pick around while the edge hovers near a cent", () => {
    const engine = start()
    play(engine, hello(200), markets(window), tick(200, 50_050))
    const fair = current(engine.read(at(200)).desk).fair?.yes ?? NaN
    expect(fair).toBeGreaterThan(0.5)
    /** The side while buying NO leaves this much after the fee, or at most a tenth of a cent more. */
    const sideAt = (edge: number) => {
      let bid = 5_000
      const left = () =>
        bid - fair * 10_000 - feePerContract(10_000 - bid, window.fees, "taker")
      while (left() < edge) bid += 10
      play(engine, quote(200, null, null, { bid, ask: bid + 100 }))
      return current(engine.read(at(200)).desk).plan?.side
    }
    expect([70, 110, 70, 110, 70, 20, 70].map(sideAt)).toEqual([
      "yes",
      "no",
      "no",
      "no",
      "no",
      "yes",
      "yes",
    ])
  })

  it("follows what was learned overnight at once", () => {
    const engine = cheap({ learned: {} })
    expect(verdictAt(engine, 200).kind).toBe("wait")
    engine.update(proven)
    expect(verdictAt(engine, 200).kind).toBe("trade")
    engine.update({ events: [] })
    expect(verdictAt(engine, 200).kind).toBe("trade")
  })

  it("asks for more when the results leave more room for error", () => {
    const vague = { KXBTC15M: learnedWith(0.5, 0.4, OPEN) }
    expect(verdictAt(cheap({ learned: vague }), 200)).toEqual({
      kind: "wait",
      reason: "unproven",
    })
  })

  it("lets a day's results count from midnight on", () => {
    const known = learnedWith(0.5, 0.02, OPEN)
    const { before, today, day } = known
    const fresh = { ...known, before: today, today: before }
    const learned = { KXBTC15M: fresh }
    expect(verdictAt(cheap({ learned }), 200).kind).toBe("wait")
    const later = { KXBTC15M: { ...fresh, day: day - 1 } }
    expect(verdictAt(cheap({ learned: later }), 200).kind).toBe("trade")
  })

  it("trusts our odds only in the part of a window where they were right", () => {
    const known = learnedWith(0.5, 0.02, OPEN)
    const [nothing] = known.today
    const before = known.before.map((part, i) =>
      i === 1 && nothing ? nothing : part
    )
    const engine = cheap({ learned: { KXBTC15M: { ...known, before } } })
    expect(verdictAt(engine, 200).kind).toBe("trade")
    play(engine, tick(300, 50_300), quote(300, 60, 61))
    expect(verdictAt(engine, 300).kind).toBe("wait")
    play(engine, tick(480, 50_300), quote(480, 60, 61))
    expect(verdictAt(engine, 480).kind).toBe("trade")
  })

  it("never trades on an old price", () => {
    const engine = cheap()
    play(engine, tick(202, 50_300))
    expect(verdictAt(engine, 202)).toMatchObject({ kind: "trade" })
    expect(verdictAt(engine, 202.001)).toEqual({
      kind: "wait",
      reason: "stale_data",
    })
  })

  it("never trades on the word of a single exchange", () => {
    const engine = start(proven)
    play(engine, hello(200), markets(window), quote(200, 60, 61))
    play(engine, tick(200, 50_300, "estimate", 1))
    expect(verdictAt(engine, 200)).toEqual({ kind: "wait", reason: "unproven" })
    expect(engine.view(window.ticker, at(200))).toMatchObject({
      model: null,
      blended: null,
    })
    play(engine, quote(201, 60, 61), tick(201, 50_300, "estimate", 2))
    expect(verdictAt(engine, 201)).toMatchObject({ kind: "trade" })

    // The last price of a minute that nobody watched comes from one exchange, too.
    const closes = history(at(240)).map((minute) => ({
      ...minute,
      close: minute.close + 300,
    }))
    const late = start({ ...proven, closes })
    play(late, hello(240), markets(window), quote(240, 60, 61))
    const { score, fair } = current(late.read(at(240.5)).desk)
    expect(fair?.yes).toBeGreaterThan(0.8)
    expect(score.verdict).toEqual({ kind: "wait", reason: "unproven" })
  })

  it("sizes by the bankroll, the share of the Kelly stake and the largest trade, and follows changes at once", () => {
    const engine = cheap()
    /** In hundredths of a contract. */
    const size = () => {
      const verdict = verdictAt(engine, 200)
      return verdict.kind === "trade"
        ? qtyFromContracts(verdict.contracts)
        : null
    }
    const bankroll = 1_000 * DOLLAR
    const tenth = size() ?? 0
    expect(tenth).toBeGreaterThan(50 * CONTRACT)
    engine.update({ settings: { bankroll, risk: "careful" } })
    expect(size()).toBe(Math.floor(tenth / 2))
    engine.update({ settings: { bankroll, risk: 5_000 } })
    // Rounding down happens once, so half of the stake buys up to four hundredths more than five times a tenth.
    expect(size()).toBeGreaterThanOrEqual(5 * tenth)
    expect(size()).toBeLessThan(5 * (tenth + 1))
    // $20 at 61¢ and a fee of 1.6653¢: $20 / $0.626653 = 31.91 contracts.
    engine.update({
      settings: { bankroll, risk: 10_000, maxTrade: 20 * DOLLAR },
    })
    expect(size()).toBe(3_191)
    engine.update({ settings: { bankroll: 0, risk: "standard" } })
    expect(size()).toBeNull()
  })

  it("keeps quiet around a scheduled event", () => {
    const event = (over: Partial<CalendarEvent>): CalendarEvent => ({
      id: "cpi",
      ts: at(300),
      title: "Inflation",
      source: "test",
      url: null,
      impact: 3,
      topic: "inflation",
      quietFrom: at(180),
      quietTo: at(420),
      exact: true,
      ...over,
    })
    const engine = cheap()
    engine.update({
      events: [
        event({
          id: "minor",
          ts: at(250),
          impact: 1,
          quietFrom: 0,
          quietTo: 0,
        }),
        event({ id: "later", ts: at(9_000), quietFrom: 1, quietTo: 2 }),
        event({}),
      ],
    })
    const { desk, alerts } = engine.read(at(200))
    expect(desk).toMatchObject({ quiet: true, nextEvent: { id: "cpi" } })
    expect(current(desk).score.verdict).toEqual({
      kind: "wait",
      reason: "news_window",
    })
    expect(kinds(alerts)).toEqual(["event"])
    expect(engine.view(window.ticker, at(200))?.newsWindow).toBe(true)
    // It has happened, but its quiet time is not over.
    expect(engine.read(at(419)).desk).toMatchObject({
      quiet: true,
      nextEvent: { id: "cpi" },
    })
    expect(engine.read(at(420)).desk).toMatchObject({
      quiet: false,
      nextEvent: { id: "later" },
    })
  })

  it("announces an edge that holds, and what became of it", () => {
    const engine = cheap()
    const seen: string[] = []
    const second = (s: number, bid: number) => {
      play(engine, tick(s, 50_300), quote(s, bid, bid + 1))
      const { alerts } = engine.read(at(s))
      seen.push(...alerts.map(({ kind }) => `${s} ${kind}`))
      return alerts
    }
    for (const s of range(200, 210)) second(s, 60)
    // Kalshi catches up: 97¢ is no bargain.
    for (const s of range(211, 220)) second(s, 97)
    expect(seen).toEqual(["202 edge", "215 edge_gone"])

    const result = { ...window, status: "settled", result: "yes" } as const
    play(engine, markets(result, nextWindow))
    expect(engine.read(at(903)).alerts).toEqual([
      expect.objectContaining({ kind: "settled", result: "yes", call: "yes" }),
    ])
    play(engine, markets(result, nextWindow))
    expect(engine.read(at(904)).alerts).toEqual([])
  })
})

describe("a new window", () => {
  const engine = start()
  play(engine, hello(0), markets(window, nextWindow))
  play(engine, ...range(0, 899).map((s) => tick(s, 50_000 + s / 100)))
  play(engine, quote(899, 60, 61), trades([print(at(899), "yes", 61, 10)]))
  const before = engine.read(at(899.9))

  it("shows the running one until its last moment", () => {
    expect(before.desk.current?.spec).toBe(window)
    expect(before.desk.next).toMatchObject({
      spec: nextWindow,
      path: [],
      settling: null,
      flow: null,
      flowFrom: null,
      // Nothing can have traded in a window that has not opened.
      flowState: "not_open",
      fair: null,
    })
    expect(before.desk.current?.path).toHaveLength(900)
    expect(before.desk.current?.flowState).toBe("some")
  })

  it("changes over at the close, to the second", () => {
    play(engine, tick(900, 50_009))
    const { desk, alerts } = engine.read(at(900))
    // Until the strike is known there is nothing to announce and nothing to price.
    expect(alerts).toEqual([])
    expect(desk).toMatchObject({
      current: { spec: nextWindow, fair: null, settling: null, book: null },
      next: null,
    })
    expect(desk.current?.path).toEqual([
      { ts: at(900), index: 50_009, model: null, market: null },
    ])
    // The picture handed out before stays as it was.
    expect(before.desk.current?.path).toHaveLength(900)

    // Silence about its trades does not mean that there are none.
    expect(desk.current?.flow).toBeNull()
    expect(desk.current?.flowState).toBe("waiting")
    play(engine, trades([], { [nextWindow.ticker]: at(900) }))
    const { flow, flowFrom, flowState } = current(engine.read(at(900.5)).desk)
    expect(flow?.all.tiers.retail.orders).toBe(0)
    expect(flowFrom).toBeNull()
    // Now somebody has looked, and nobody has traded.
    expect(flowState).toBe("none")
  })

  it("announces the new one and the result of the old one", () => {
    const opened = {
      ...nextWindow,
      status: "open",
      floorStrike: 50_008.7,
    } as const
    const done = {
      ...window,
      status: "determined",
      result: "yes",
      settledAt: 50_008.7,
    } as const
    play(engine, tick(902, 50_010), markets(done, opened))
    const { desk, alerts } = engine.read(at(902))
    expect(alerts).toEqual([
      expect.objectContaining({
        kind: "settled",
        spec: done,
        result: "yes",
        call: null,
      }),
      expect.objectContaining({ kind: "opened", spec: opened }),
    ])
    expect(desk.current?.fair?.yes).toBeCloseTo(0.5, 1)
    // Told once. The result coming again changes nothing.
    play(engine, markets(done, opened))
    expect(engine.read(at(903)).alerts).toEqual([])
  })

  it("announces what the old one paid when it was settled between yes and no", () => {
    const other = start()
    play(other, hello(0), markets(window, nextWindow))
    const done = { ...window, status: "settled", payout: 4_000 } as const
    play(other, tick(902, 50_010), markets(done, nextWindow))
    const settled = (s: number) =>
      other.read(at(s)).alerts.filter(({ kind }) => kind === "settled")
    expect(settled(902)).toEqual([
      expect.objectContaining({ spec: done, result: 4_000, call: null }),
    ])
    // Told once, like any other result.
    play(other, markets(done, nextWindow))
    expect(settled(903)).toEqual([])
  })

  it("does not go back for a late reading of the old one", () => {
    play(engine, tick(898.5, 40_000))
    const { path } = current(engine.read(at(903)).desk)
    expect(path.map(({ ts }) => ts)).toEqual([at(900), at(902)])
  })
})

describe("a page opened 20 seconds before the close", () => {
  // 20 readings at 50,010 and 20 at 49,970: their average is 49,990.
  const lastMinute = range(841, 880).map((s) =>
    tick(s, s <= 860 ? 50_010 : 49_970)
  )
  const open = (events: LiveEvent[]) => {
    const engine = start({ closes: history(at(840)) })
    play(engine, hello(880), markets(window, nextWindow), ...events)
    play(engine, quote(880, 40, 41))
    return engine
  }

  it("does not pretend to know the average it has not seen", () => {
    const engine = open([tick(880, 49_970)])
    const { desk } = engine.read(at(880))
    const { settling, flow, flowFrom, path, fair, score } = current(desk)
    expect(settling).toBeNull()
    expect(flowFrom).toBe(at(880))
    expect(flow).toBeNull()
    expect(score.verdict).toEqual({ kind: "wait", reason: "unproven" })
    // The minutes before are known from the history, one price each.
    expect(path.map(({ ts }) => ts)).toEqual([
      ...range(0, 14).map((minute) => at(minute * 60)),
      at(880),
    ])

    const known = current(open(lastMinute).read(at(880)).desk)
    expect(fair?.sd).toBeGreaterThan(1.5 * (known.fair?.sd ?? Infinity))
  })

  it("knows it once the stream has caught up", () => {
    const engine = open(lastMinute)
    const old = [print(at(300), "yes", 50, 10), print(at(870), "no", 45, 10)]
    play(engine, trades(old, { [window.ticker]: OPEN }))
    const { settling, flow, flowFrom, fair } = current(
      engine.read(at(880)).desk
    )
    // (60 × 50,000 − 20 × 50,010 − 20 × 49,970) / 20.
    expect(settling).toEqual({ readings: 40, average: 49_990, needed: 50_020 })
    expect(flowFrom).toBeNull()
    expect(flow?.minute.tiers.retail).toMatchObject({ yes: 0, orders: 1 })
    expect(flow?.all.tiers.retail).toMatchObject({
      yes: 5 * DOLLAR,
      no: 5.5 * DOLLAR,
      orders: 2,
    })
    // Two thirds are known. The rest at 49,970 makes 49,983.33.
    expect(fair?.expected).toBeCloseTo(49_983.33, 2)
    expect(fair?.yes).toBeLessThan(0.05)
  })

  it("does not call the average known when the readings stop", () => {
    const engine = open(lastMinute)
    const settlingAt = (seconds: number) =>
      current(engine.read(at(seconds)).desk).settling
    expect(settlingAt(885.9)).toMatchObject({ readings: 40, needed: 50_020 })
    // Six seconds are missing now. In the middle of the minute that would be too many as well.
    expect(settlingAt(886)).toBeNull()
    expect(settlingAt(899)).toBeNull()
  })

  it("takes the trades and orders from before as history, not as news", () => {
    const engine = open(lastMinute)
    const whale = (seconds: number) => print(at(seconds), "yes", 50, 60_000)
    play(engine, trades([whale(300), whale(870)], { [window.ticker]: OPEN }))
    const { orders, alerts } = engine.read(at(880))
    expect(orders.map(({ ts }) => ts)).toEqual([at(300), at(870)])
    expect(alerts.map(({ ts }) => ts)).toEqual([at(870)])
    expect(engine.read(at(881)).orders).toEqual([])
  })
})

describe("a reconnect in the last minute", () => {
  const book = { ticker: window.ticker, ts: at(860), bids: [], asks: [] }
  function untilBreak() {
    const engine = start()
    play(engine, hello(-5), markets(window, nextWindow))
    play(engine, ...range(0, 860).map((s) => tick(s, 50_000)))
    play(engine, trades([print(at(855), "yes", 50, 10)]))
    play(engine, quote(860, 50, 51), { type: "book", book })
    return engine
  }

  it("forgets the prices and keeps everything else", () => {
    const engine = untilBreak()
    expect(current(engine.read(at(860)).desk).book).toBe(book)
    play(engine, hello(875))
    const { desk } = engine.read(at(875))
    expect(desk.index?.value).toBe(50_000)
    expect(current(desk)).toMatchObject({
      quote: null,
      book: null,
      score: { market: null, blended: null },
      flowFrom: at(875),
      flow: { all: { tiers: { retail: { yes: 5 * DOLLAR, orders: 1 } } } },
    })
    expect(current(desk).score.verdict).toEqual({
      kind: "wait",
      reason: "no_quote",
    })
    expect(current(desk).path).toHaveLength(861)
  })

  it("takes the missed readings and trades from the snapshot", () => {
    const engine = untilBreak()
    play(engine, hello(875), markets(window, nextWindow))
    play(engine, tick(875, 50_040))
    // 14 of 35 readings are missing: too many to call the average known.
    expect(current(engine.read(at(875)).desk).settling).toBeNull()
    play(engine, ...range(855, 874).map((s) => tick(s, 50_000)))
    play(
      engine,
      trades([print(at(855), "yes", 50, 10, { id: "again" })], {
        [window.ticker]: at(850),
      })
    )
    const { settling, flowFrom, path } = current(engine.read(at(875)).desk)
    expect(settling?.readings).toBe(35)
    expect(settling?.average).toBeCloseTo(50_000 + 40 / 35, 8)
    expect(flowFrom).toBeNull()
    expect(path).toHaveLength(876)
  })

  it("lets old prices from a slow snapshot in only when they are newer", () => {
    const engine = untilBreak()
    play(engine, hello(875), quote(875, 70, 71), quote(874, 20, 21))
    expect(current(engine.read(at(875)).desk).quote?.bid).toBe(7_000)
  })
})

describe("a server that says nothing any more", () => {
  /** Kalshi's side ends after 200 seconds. The exchanges go on. */
  function untilSilence() {
    const engine = start(proven)
    const { ticker } = window
    play(engine, hello(0), markets(window), quote(200, 60, 61))
    play(engine, {
      type: "book",
      book: { ticker, ts: at(200), bids: [], asks: [] },
    })
    play(engine, trades([print(at(190), "yes", 60, 100)], { [ticker]: OPEN }))
    play(engine, ...range(1, 300).map((s) => tick(s, 50_300, "estimate", 2)))
    return engine
  }
  const unknown = {
    quote: null,
    book: null,
    flow: null,
    score: { market: null, blended: null, edgeYes: null, edgeNo: null },
  }

  it("shows no price that nobody has confirmed for 15 seconds, and says why", () => {
    const engine = untilSilence()
    const before = current(engine.read(at(215)).desk)
    expect(before.quote?.bid).toBe(6_000)
    expect(before.score.market).toBe(0.605)
    const { desk } = engine.read(at(215.001))
    expect(current(desk)).toMatchObject(unknown)
    expect(current(desk).fair?.yes).toBeGreaterThan(0.8)
    // The price is too old, which is not the same as a market without buyers or sellers.
    const verdict = { kind: "wait", reason: "stale_data" }
    expect(current(desk).score.verdict).toEqual(verdict)
    expect(current(engine.read(at(300)).desk).score.verdict).toEqual(verdict)
    // A rule is told how old the last price is and decides for itself.
    expect(engine.view(window.ticker, at(230))).toMatchObject({
      bid: 6_000,
      quoteAgeMs: 30 * SECOND,
      blended: null,
    })
  })

  it("does not take missing trades for a quiet market", () => {
    const engine = untilSilence()
    expect(
      current(engine.read(at(215)).desk).flow?.minute.tiers.retail
    ).toEqual(expect.objectContaining({ orders: 1 }))
    expect(current(engine.read(at(215)).desk).flowState).toBe("some")
    expect(current(engine.read(at(260)).desk).flow).toBeNull()
    expect(current(engine.read(at(260)).desk).flowState).toBe("unknown")

    // Back again. What was traded in the meantime comes with the snapshot.
    play(engine, hello(270), markets(window), quote(270, 60, 61))
    play(
      engine,
      trades([print(at(230), "no", 60, 100)], { [window.ticker]: OPEN })
    )
    const { flow, flowFrom, flowState } = current(engine.read(at(270)).desk)
    expect(flow?.minute.tiers.retail.orders).toBe(1)
    expect(flow?.all.tiers.retail.orders).toBe(2)
    expect(flowFrom).toBeNull()
    expect(flowState).toBe("some")
  })
})

describe("what is known about a window's trades", () => {
  const { ticker } = window
  const stateAt = (engine: Engine, seconds: number) => {
    const { flow, flowState } = current(engine.read(at(seconds)).desk)
    // The totals are there exactly when the trades are known.
    expect(flow !== null).toBe(flowState === "none" || flowState === "some")
    return flowState
  }
  /** Kalshi confirms its prices every second for as long as it is there. */
  const alive = (engine: Engine, from: number, to: number) =>
    play(engine, ...range(from, to).map((s) => quote(s, 60, 61)))

  it("tells no trades from no word about them", () => {
    const engine = start()
    play(engine, hello(100), markets(window))
    alive(engine, 100, 130)
    expect(stateAt(engine, 101)).toBe("waiting")
    // Whoever waits this long for an answer is not going to get one.
    expect(stateAt(engine, 115)).toBe("waiting")
    expect(stateAt(engine, 115.001)).toBe("unknown")
    play(engine, trades([], { [ticker]: OPEN }))
    expect(stateAt(engine, 120)).toBe("none")
    play(engine, trades([print(at(121), "yes", 50, 10)]))
    expect(stateAt(engine, 122)).toBe("some")
    // Before the trade, nobody had traded.
    expect(stateAt(engine, 120.5)).toBe("none")
  })

  it("counts a trade as word about the trades", () => {
    const engine = start()
    play(engine, hello(100), markets(window), quote(100, 60, 61))
    play(engine, trades([print(at(101), "no", 40, 10)]))
    const { flowState, flowFrom } = current(engine.read(at(102)).desk)
    expect(flowState).toBe("some")
    // What was traded before the page was opened is still missing.
    expect(flowFrom).toBe(at(100))
  })

  it("believes a sender that has to ask for trades only as long as it keeps asking", () => {
    const engine = start()
    play(engine, hello(0), markets(window))
    alive(engine, 0, 60)
    const read = (seconds: number, prints: Print[] = []) =>
      play(engine, trades(prints, undefined, { [ticker]: at(seconds) }))
    play(engine, trades([], { [ticker]: OPEN }, { [ticker]: at(1) }))
    expect(stateAt(engine, 2)).toBe("none")
    read(5, [print(at(3), "yes", 50, 10)])
    read(9)
    expect(stateAt(engine, 24)).toBe("some")
    // Prices still come, but nobody has read the trades for more than 15 seconds.
    expect(stateAt(engine, 24.001)).toBe("unknown")
    expect(engine.read(at(30)).desk.current?.quote?.bid).toBe(6_000)
    // A read for another contract says nothing about this one.
    play(engine, trades([], undefined, { OTHER: at(30) }))
    expect(stateAt(engine, 30)).toBe("unknown")
    read(31)
    expect(stateAt(engine, 31)).toBe("some")
    // An older word that arrives late does not take the newer one back.
    read(20)
    expect(stateAt(engine, 46)).toBe("some")
  })

  it("lets the trades outlive the prices when only the prices stopped", () => {
    const engine = start()
    play(engine, hello(0), markets(window), quote(1, 60, 61))
    play(engine, trades([], { [ticker]: OPEN }, { [ticker]: at(1) }))
    play(engine, trades([], undefined, { [ticker]: at(40) }))
    const { quote: last, flowState } = current(engine.read(at(41)).desk)
    expect(last).toBeNull()
    expect(flowState).toBe("none")
  })

  it("asks a new connection again whether it has to ask for trades", () => {
    const engine = start()
    play(engine, hello(0), markets(window), quote(1, 60, 61))
    play(engine, trades([], { [ticker]: OPEN }, { [ticker]: at(1) }))
    // The live feed is back. It hears of every trade and never says when it read them.
    play(engine, hello(10), markets(window))
    alive(engine, 10, 60)
    play(engine, trades([], { [ticker]: OPEN }))
    expect(stateAt(engine, 60)).toBe("none")
  })
})

describe("late and repeated events", () => {
  const events = [
    hello(0),
    markets(window, nextWindow),
    ...range(0, 300).flatMap((s) => [
      tick(s, 50_000 + 20 * Math.sin(s / 20)),
      quote(s, 50 + (s % 7), 52 + (s % 7)),
      trades([
        print(at(s) + 10, s % 3 ? "yes" : "no", 50, 1 + (s % 90), {
          id: `trade-${s}`,
        }),
      ]),
    ]),
  ]
  const deskAfter = (played: LiveEvent[]) => {
    const engine = start()
    play(engine, ...played)
    return engine.read(at(300.5)).desk
  }
  const once = deskAfter(events)

  it("counts everything once", () => {
    expect(current(once).flow?.all.tiers.retail.orders).toBe(301)
    expect(deskAfter(events.flatMap((event) => [event, event]))).toEqual(once)
    expect(deskAfter([...events, ...events.slice(1)])).toEqual(once)
  })

  it("draws the same picture when events swap places on the way", () => {
    const swapped = events.map((event, i) => {
      // Every tenth event arrives 25 events later than it should.
      if (i < 2 || i > 850) return event
      const [late, early] = [events[i - 25], events[i + 1]]
      return i % 26 === 25
        ? (late ?? event)
        : i % 26 === 0
          ? event
          : (early ?? event)
    })
    const missing = events.filter((event) => !swapped.includes(event))
    const desk = deskAfter([...swapped, ...missing])
    expect(current(desk).flow).toEqual(current(once).flow)
    expect(current(desk).path.map(({ index }) => index)).toEqual(
      current(once).path.map(({ index }) => index)
    )
    // The forecast is made when a minute ends, so readings that come later than that are missing from it.
    const { sd15m, ...index } = desk.index ?? {}
    expect({ ...once.index }).toMatchObject(index)
    expect((sd15m ?? 0) / (once.index?.sd15m ?? 0)).toBeCloseTo(1, 1)
  })
})

describe("the hour", () => {
  const closeTs = window.closeTs
  const hourly = (over: Partial<MarketSpec>) =>
    market({ openTs: closeTs - HOUR, closeTs, floorInclusive: false, ...over })
  const above = [49_900, 50_000, 50_100, 50_200].map((strike) =>
    hourly({
      ticker: `KXBTCD-26DEC2810-T${strike - 0.01}`,
      kind: "above",
      floorStrike: strike - 0.01,
    })
  )
  const ranges = [
    hourly({
      ticker: "KXBTC-26DEC2810-T49900",
      kind: "range",
      floorStrike: null,
      capStrike: 49_899.99,
      floorInclusive: true,
    }),
    hourly({
      ticker: "KXBTC-26DEC2810-B49950",
      kind: "range",
      floorStrike: 49_900,
      capStrike: 49_999.99,
      floorInclusive: true,
    }),
  ]
  const later = above.map((spec) => ({
    ...spec,
    ticker: spec.ticker.replace("2810", "2811"),
    openTs: closeTs,
    closeTs: closeTs + HOUR,
    status: "unopened" as const,
  }))

  function ladder(prices: readonly number[]) {
    const engine = start()
    play(engine, hello(200), markets(...later, ...ranges, ...above, window))
    play(engine, tick(200, 50_050), quote(200, 60, 61))
    above.forEach(({ ticker }, i) => {
      const bid = prices[i] ?? 1
      play(engine, quote(200, bid, bid + 1, { ticker }))
    })
    return engine.read(at(200)).desk
  }

  it("lists both hours, highest contract first", () => {
    const { hours } = ladder([80, 60, 40, 20])
    expect(hours.map((hour) => hour.closeTs)).toEqual([closeTs, closeTs + HOUR])
    const [hour] = hours
    expect(hour?.eventTicker).toBe("KXBTCD-26DEC2810")
    // Every hourly contract says which way it is likely to end.
    for (const { plan, fair } of [
      ...(hour?.above ?? []),
      ...(hour?.ranges ?? []),
    ])
      expect(plan?.finish).toBe((fair?.yes ?? NaN) >= 0.5 ? "yes" : "no")
    expect(hour?.above.map(({ spec }) => spec.floorStrike)).toEqual([
      50_199.99, 50_099.99, 49_999.99, 49_899.99,
    ])
    expect(hour?.ranges.map(({ spec }) => spec.floorStrike)).toEqual([
      49_900,
      null,
    ])
    expect(hour?.locks).toEqual([])
  })

  it("prices every contract from one forecast, so they never contradict each other", () => {
    const desk = ladder([80, 60, 40, 20])
    const [hour] = desk.hours
    const odds = hour?.above.map(({ fair }) => fair?.yes ?? NaN) ?? []
    expect(odds).toEqual(odds.toSorted((a, b) => a - b))
    const [middle] = hour?.ranges ?? []
    // Between 49,900 and 50,000 is above 49,900 but not above 50,000.
    expect(middle?.fair?.yes).toBeCloseTo((odds[3] ?? 0) - (odds[2] ?? 0), 10)
    // The 15-minute contract has the same strike and close, so the same average decides it.
    expect(current(desk).fair).toMatchObject({
      expected: hour?.above[2]?.fair?.expected,
      sd: hour?.above[2]?.fair?.sd,
    })
    const total = (key: "model" | "market") =>
      hour?.buckets.reduce((sum, bucket) => sum + (bucket[key] ?? NaN), 0)
    expect(total("model")).toBeCloseTo(1, 10)
    expect(total("market")).toBeCloseTo(1, 10)
  })

  const bothProven = {
    learned: {
      KXBTC15M: learnedWith(0.5, 0.02, OPEN),
      KXBTCD: learnedWith(0.5, 0.02, OPEN),
    },
  }

  const all = (dollars: number) => ({
    bankroll: dollars * DOLLAR,
    risk: 10_000,
  })

  it("spends the bankroll once on contracts that close together, the best trade first", () => {
    // Most of the bankroll goes into each of them, so there is not enough for both stakes.
    const sure = learnedWith(1, 0.02, OPEN)
    const engine = start({
      learned: { KXBTC15M: sure, KXBTCD: sure },
      settings: all(0.98),
    })
    play(engine, hello(200), markets(...above, window))
    // $1,000 above the strike of two contracts that are both on offer far below their worth.
    play(engine, tick(200, 51_000), quote(200, 60, 61))
    const twin = above[2]?.ticker
    play(engine, quote(200, 50, 51, { ticker: twin }))
    const views = () => {
      const { hours } = engine.read(at(200)).desk
      const own = hours[0]?.above.find(({ spec }) => spec.ticker === twin)
      return [own, current(engine.read(at(200)).desk)].map(
        (view) => view?.score.verdict
      )
    }
    const bought = (contracts: number, price: number): unknown =>
      expect.objectContaining({ kind: "trade", contracts, price })
    // The Kelly stake of the first is 75.2% of the 98¢: 1.39 at 52.75¢ with the fee cost 73.33¢.
    // The other one's would be 78.3%, and the 24.67¢ that are left pay for 0.39 at 62.67¢.
    expect(views()).toEqual([bought(1.39, 5_100), bought(0.39, 6_100)])
    // With twice the stake the first takes everything: 1.85 leave 0.41¢, and a hundredth of the other costs 0.63¢.
    engine.update({ settings: { bankroll: 0.98 * DOLLAR, risk: 20_000 } })
    expect(views()).toEqual([
      bought(1.85, 5_100),
      { kind: "wait", reason: "no_room" },
    ])
    engine.update({ settings: all(0.98) })
    // The other way round once the other one is the better bargain: 1.52 at 46.73¢ leave 26.96¢, so 0.51 at 52.75¢.
    play(engine, quote(200, 44, 45))
    expect(views()).toEqual([bought(0.51, 5_100), bought(1.52, 4_500)])
  })

  it("adds up what every contract takes from the bankroll, one closing time at a time", () => {
    const engine = start({ ...bothProven, settings: all(20) })
    const [, low, middle] = above
    const evening = above.slice(2, 3).map((spec) => ({
      ...spec,
      ticker: spec.ticker.replace("2810", "2811"),
      closeTs: closeTs + HOUR,
    }))
    play(engine, hello(200), markets(...above, ...evening, window))
    play(engine, tick(200, 50_400), quote(200, 60, 61))
    // Only 10 contracts are on offer at the best price.
    const few = { ticker: middle?.ticker, askQty: 1_000 }
    play(engine, quote(200, 50, 51, few))
    play(engine, quote(200, 70, 71, { ticker: low?.ticker }))
    play(engine, quote(200, 50, 51, { ticker: evening[0]?.ticker }))
    const { current: own, hours } = engine.read(at(200)).desk
    const verdicts = [own, ...hours.flatMap((hour) => hour.above)].flatMap(
      (view) =>
        view?.quote ? [[view.spec.ticker, view.score.verdict] as const] : []
    )
    const bought = (contracts: number, price: number): unknown =>
      expect.objectContaining({ kind: "trade", contracts, price })
    // 10 at 51¢ and 15.35 at 61¢ with their fees make $14.89 of the $20. The Kelly stake of the third is $10.32,
    // and 7.04 at 71¢ are what the rest pays for. The next hour has $20 of its own.
    expect(Object.fromEntries(verdicts)).toEqual({
      [middle?.ticker ?? ""]: bought(10, 5_100),
      [window.ticker]: bought(15.35, 6_100),
      [low?.ticker ?? ""]: bought(7.04, 7_100),
      [evening[0]?.ticker ?? ""]: bought(12.73, 5_100),
    })
  })

  it("finds quotes that contradict each other, the 15-minute contract included", () => {
    // Up costs 61¢ and pays at 50,000 or above. Above 50,000 sells for 70¢.
    const { hours } = ladder([80, 70, 40, 20])
    const [lock] = hours[0]?.locks ?? []
    expect(lock?.legs).toEqual(
      expect.arrayContaining([
        { ticker: window.ticker, side: "yes", price: 6_100 },
      ])
    )
    expect(lock?.profit).toBeGreaterThan(0)
  })
})

describe("one contract for a trading rule", () => {
  it("answers with everything a rule may know", () => {
    const engine = start(proven)
    play(engine, hello(0), markets(window))
    play(engine, ...range(1, 200).map((s) => tick(s, 50_000 + s)))
    play(engine, quote(100, 50, 52), quote(130, null, 52), quote(199, 60, 61))
    play(engine, trades([print(at(190), "no", 40, 60_000)]))
    const view = engine.view(window.ticker, at(200))
    const desk = engine.read(at(200)).desk
    expect(view).toMatchObject({
      ts: at(200),
      spec: window,
      bid: 6_000,
      ask: 6_100,
      bidQty: 1_000_000,
      quoteAgeMs: SECOND,
      model: current(desk).fair?.yes,
      blended: current(desk).score.blended,
      newsWindow: false,
    })
    // The history went up and down: 15 minutes before the open it stood $30 away.
    expect(view?.lastWindowSd).toBe(0)
    expect(view?.past.index(60)).toBe(50_140)
    expect(view?.past.index(300)).toBeNull()
    expect(view?.past.mid(0)).toBe(6_050)
    expect(view?.past.mid(100)).toBe(5_100)
    expect(view?.past.mid(70)).toBeNull()
    expect(view?.past.mid(80)).toBeNull()
    // 60,000 contracts of NO at 60¢.
    expect(view?.past.bigNet(60)).toBe(-36_000 * DOLLAR)
    expect(engine.view("SOMETHING-ELSE", at(200))).toBeNull()
  })

  it.each([
    ["ahead of", -5],
    ["behind", 5],
  ])(
    "knows the age of a price when our clock is 5 seconds %s Kalshi's",
    (_way, gap) => {
      const engine = start()
      const steady = (seconds: number): LiveEvent =>
        quote(seconds + gap, 60, 61, { provenTs: at(seconds) })
      play(engine, hello(200), markets(window), tick(200, 50_060), steady(200))
      play(engine, steady(201), tick(201, 50_060))
      const verdict = (seconds: number) =>
        current(engine.read(at(seconds)).desk).score.verdict
      const stale = { kind: "wait", reason: "stale_data" }
      expect(engine.view(window.ticker, at(201.5))?.quoteAgeMs).toBe(500)
      expect(verdict(201.5)).not.toEqual(stale)
      // Bitcoin's price goes on, and nobody confirms the contract's.
      play(engine, tick(203, 50_060))
      expect(verdict(203)).not.toEqual(stale)
      expect(verdict(203.001)).toEqual(stale)
      expect(engine.view(window.ticker, at(203.5))?.quoteAgeMs).toBe(2_500)
    }
  )

  it.each([
    ["ahead of", -5],
    ["behind", 5],
  ])(
    "knows the age and the newest value of the index when our clock is 5 seconds %s its own",
    (_way, gap) => {
      const engine = start(proven)
      /** The contract's price is confirmed all the time. Only the index is in question. */
      const confirmed = (seconds: number): LiveEvent =>
        quote(seconds + gap, 60, 61, { provenTs: at(seconds) })
      const reading = (seconds: number, price: number): LiveEvent => {
        const { ts, value } = { ts: at(seconds + gap), value: price }
        const provenTs = at(seconds)
        const source = "official"
        return { type: "index", tick: { ts, provenTs, value, source } }
      }
      play(engine, hello(180), markets(window))
      play(engine, ...range(180, 201).map((s) => reading(s, 50_000 + s)))
      play(engine, confirmed(201))
      const verdict = (seconds: number) =>
        current(engine.read(at(seconds)).desk).score.verdict
      const stale = { kind: "wait", reason: "stale_data" }
      const view = (seconds: number) => engine.view(window.ticker, at(seconds))
      // Not one of the readings from 5 seconds earlier.
      expect(view(201.5)?.past.index(0)).toBe(50_201)
      expect(view(201.5)?.past.index(10)).toBe(50_191)
      expect(engine.read(at(201.5)).desk.index?.value).toBe(50_201)
      expect(view(201.5)?.model).not.toBeNull()
      expect(verdict(201.5)).not.toEqual(stale)

      play(engine, confirmed(203))
      expect(verdict(203)).not.toEqual(stale)
      expect(view(203)?.model).not.toBeNull()
      expect(verdict(203.001)).toEqual(stale)
      expect(view(203.001)?.model).toBeNull()

      // Our clock was set back, so nobody knows how old the last reading is.
      const last = reading(201, 50_201)
      if (last.type !== "index") throw new Error("not a reading")
      play(engine, { ...last, tick: { ...last.tick, provenTs: 0 } })
      expect(view(201.5)?.model).toBeNull()
      expect(view(201.5)?.past.index(0)).toBeNull()
      expect(engine.read(at(201.5)).desk.index).toBeNull()
      play(engine, reading(202, 50_202))
      expect(view(202)?.past.index(0)).toBe(50_202)
    }
  )

  describe("how late it is", () => {
    /** Dated `gap` seconds later by Kalshi's side than by our clock. The proof leaves 0.3 seconds of doubt, for the index and for the price alike. */
    const dated = (seconds: number, gap: number) => ({
      ts: at(seconds + gap),
      provenTs: at(seconds - 0.3),
    })
    const reading = (seconds: number, gap = 0): LiveEvent => ({
      type: "index",
      tick: { ...dated(seconds, gap), value: 50_000, source: "official" },
    })
    const priced = (seconds: number, gap = 0): LiveEvent =>
      quote(seconds + gap, 60, 61, { provenTs: dated(seconds, gap).provenTs })
    const delay = (engine: Engine, seconds: number) =>
      engine.view(window.ticker, at(seconds))?.indexDelayMs

    it.each([
      ["right", 0],
      ["5 seconds ahead of Kalshi's", -5],
      ["5 seconds behind Kalshi's", 5],
    ])("measures the same delay when our clock is %s", (_way, gap) => {
      const engine = start(proven)
      play(engine, hello(180), markets(window))
      play(engine, reading(200, gap), priced(200.5, gap))
      expect(delay(engine, 200.6)).toBe(500)
      // The price is confirmed, and the next reading is late.
      play(engine, priced(202.2, gap))
      expect(delay(engine, 202.4)).toBe(2_200)
      // It counts from the newest price, not from the time of the look.
      expect(delay(engine, 202.9)).toBe(2_200)
      // An index that is ahead of the price is not late.
      play(engine, reading(203, gap), priced(202.9, gap))
      expect(delay(engine, 203)).toBe(-100)
    })

    it("names the moment of the reading in the odds by our own clock, however old the price is", () => {
      const engine = start(proven)
      play(engine, hello(180), markets(window))
      play(engine, reading(200, 5), priced(200, 5))
      const indexTs = (seconds: number) =>
        engine.view(window.ticker, at(seconds))?.indexTs
      expect(indexTs(200.6)).toBe(at(199.7))
      play(engine, reading(201, 5))
      expect(indexTs(201.2)).toBe(at(200.7))
    })

    it("tells whether the minute that just ended is in the forecast", () => {
      const engine = start(proven)
      play(engine, hello(100), markets(window), priced(100))
      play(engine, ...range(100, 179).map((s) => reading(s)))
      const age = (seconds: number) =>
        engine.view(window.ticker, at(seconds))?.minuteAgeMs
      expect(age(180.2)).toBe(59_000)
      play(engine, reading(180), reading(181))
      expect(age(181)).toBe(1_000)
    })

    it("says nothing without odds, without a price, or while nothing is proven", () => {
      const engine = start(proven)
      play(engine, hello(180), markets(window))
      expect(delay(engine, 181)).toBeNull()
      play(engine, reading(200))
      expect(delay(engine, 200)).toBeNull()
      play(engine, quote(200, 60, 61, { provenTs: 0 }))
      expect(delay(engine, 200)).toBeNull()
      play(engine, priced(201))
      expect(delay(engine, 201)).toBe(1_000)
      const last = reading(200)
      if (last.type !== "index") throw new Error("not a reading")
      play(engine, { ...last, tick: { ...last.tick, provenTs: 0 } })
      expect(delay(engine, 201)).toBeNull()
    })
  })

  it("forgets our own estimates when the clock that dated them was set back", () => {
    const engine = start()
    const estimate = (seconds: number, provenTs?: number): LiveEvent => ({
      type: "index",
      tick: {
        ts: at(seconds),
        ...(provenTs !== undefined && { provenTs }),
        value: 50_000 + seconds,
        source: "estimate",
        venues: 2,
      },
    })
    const price = (seconds: number) =>
      engine.view(window.ticker, at(seconds))?.past.index(0)
    play(engine, hello(180), markets(window))
    play(engine, ...range(100, 201).map((s) => estimate(s)))
    expect(price(201)).toBe(50_201)

    // A minute back, at a time for which there is an old reading.
    play(engine, estimate(201, 0))
    expect(price(142)).toBeNull()
    play(engine, estimate(142.5))
    expect(price(143)).toBe(50_142.5)
    expect(price(190)).toBeNull()
  })

  it("has no price before the first quote", () => {
    const engine = start()
    play(engine, hello(200), markets(window), tick(200, 50_000))
    expect(engine.view(window.ticker, at(200))).toMatchObject({
      bid: null,
      ask: null,
      bidQty: 0,
      quoteAgeMs: Infinity,
      blended: null,
    })
  })

  it("says which minute the odds rest on, so that a decision on the minute can wait for its last reading", () => {
    const engine = start()
    const minuteTs = (seconds: number) =>
      engine.view(window.ticker, at(seconds))?.minuteTs
    play(engine, hello(120), markets(window))
    play(engine, ...range(121, 239).map((s) => tick(s, 50_000 + s)))
    // Four minutes into the window. The reading that ends the fourth is still on its way.
    expect(minuteTs(240.1)).toBe(at(180))
    const before = engine.view(window.ticker, at(240.1))?.model
    play(engine, tick(240, 50_239))
    expect(minuteTs(240.1)).toBe(at(240))
    // The price is the same. The odds have one minute more to go by.
    expect(engine.view(window.ticker, at(240.1))?.model).not.toBe(before)
    expect(minuteTs(299.9)).toBe(at(240))

    const young = start({ closes: [] })
    play(young, hello(200), markets(window), tick(200, 50_000))
    expect(young.view(window.ticker, at(200))).toMatchObject({
      model: null,
      minuteTs: null,
    })
  })

  describe("with the numbers that are learned each night", () => {
    const { ticker, closeTs, seriesTicker } = window
    const midnight = Math.floor(OPEN / (24 * HOUR)) * 24 * HOUR
    const nightOf = (ts: number, more: number): ModelNight => ({
      ts,
      hours: BITCOIN_MODEL.hours,
      minutes: BITCOIN_MODEL.minutes,
      horizons: BITCOIN_MODEL.horizons.map((horizon) => ({
        ...horizon,
        weights: horizon.weights.map((weight, i) => weight + (i ? 0 : more)),
      })),
    })
    const night = nightOf(midnight, 0.8)
    const lessons = learnedWith(0.8, 0.02, OPEN)
    const nightly: NightlyNumbers = {
      nights: { BTC: [night] },
      learned: { [seriesTicker]: lessons },
    }
    const following = (over: Partial<EngineInputs> = {}): Engine => {
      const engine = start({ ...proven, ...over })
      play(engine, hello(200), markets(window))
      play(engine, tick(200, 50_060), quote(200, 58, 59))
      return engine
    }
    const oddsOf = (engine: Engine, numbers?: "nightly") => {
      const view = engine.view(ticker, at(200), numbers)
      return {
        model: view?.model,
        blended: view?.blended,
        nightTs: view?.nightTs,
      }
    }

    it("gives a rule that asks for them the odds of the night, with the trust that belongs to these odds", () => {
      const engine = following({ nightly })
      const volatility = createVolatility(
        history(),
        modelOn(BITCOIN_MODEL, night)
      )
      const reading = {
        ts: at(200),
        value: 50_060,
        source: "official",
      } as const
      const forecast =
        volatility &&
        forecastAverage(addReading(createWindow(closeTs), reading), volatility)
      const model = (forecast && fairValue(window, forecast)?.yes) ?? NaN
      expect(oddsOf(engine, "nightly")).toEqual({
        model,
        blended: combine(
          trustAt(lessons, at(200)),
          window,
          at(200),
          model,
          0.585
        ).odds,
        nightTs: midnight,
      })
    })

    it("leaves everything else on the fixed numbers", () => {
      const engine = following({ nightly })
      const without = following()
      const fixed = oddsOf(without)
      expect(fixed.nightTs).toBeNull()
      expect(oddsOf(engine)).toEqual(fixed)
      expect(oddsOf(engine, "nightly").model).not.toBe(fixed.model)
      // In whatever order they are asked for.
      expect(oddsOf(engine)).toEqual(fixed)
      expect(engine.read(at(200))).toEqual(without.read(at(200)))
      expect(engine.features(ticker, at(200))).toEqual(
        without.features(ticker, at(200))
      )
    })

    it.each<[string, NightlyNumbers | undefined]>([
      ["nothing was learned at night", undefined],
      ["the coin has no night yet", { ...nightly, nights: {} }],
      ["only another coin has one", { ...nightly, nights: { ETH: [night] } }],
      [
        "the first night is still to come",
        { ...nightly, nights: { BTC: [nightOf(at(300), 0.8)] } },
      ],
      ["nobody knows how far to trust its odds", { ...nightly, learned: {} }],
    ])("lets the fixed ones stand in while %s", (_why, known) => {
      expect(oddsOf(following({ nightly: known }), "nightly")).toEqual(
        oddsOf(following())
      )
    })

    describe("and the tails of the window, for a level of the hour that closes with it", () => {
      const hour = market({
        ticker: "KXBTCD-26DEC2810-T50099.99",
        seriesTicker: "KXBTCD",
        kind: "above",
        openTs: closeTs - HOUR,
        floorStrike: 50_099.99,
        floorInclusive: false,
      })
      const knowing = (known?: NightlyNumbers): Engine => {
        const engine = following({ nightly: known })
        play(engine, markets(window, hour))
        play(engine, quote(200, 58, 59, { ticker: hour.ticker }))
        return engine
      }
      const asked = (engine: Engine, ...how: ["nightly"?, "window"?]) => {
        const view = engine.view(hour.ticker, at(200), ...how)
        return {
          model: view?.model,
          blended: view?.blended,
          nightTs: view?.nightTs,
        }
      }

      it.each<[string, NightlyNumbers["learned"]]>([
        ["about the 15-minute windows alone", nightly.learned],
        ["at all", {}],
      ])(
        "needs only the nights: nothing has to be learned about the levels when something was learned %s",
        (_what, learned) => {
          const volatility = createVolatility(
            history(),
            modelOn(BITCOIN_MODEL, night)
          )
          const reading = {
            ts: at(200),
            value: 50_060,
            source: "official",
          } as const
          const forecast =
            volatility &&
            forecastAverage(
              addReading(createWindow(closeTs), reading),
              volatility
            )
          const engine = knowing({ ...nightly, learned })
          expect(asked(engine, "nightly", "window")).toEqual({
            model: forecast && fairValue(hour, forecast, "window")?.yes,
            blended: null,
            nightTs: midnight,
          })
          // Whoever asks without the tails still waits until something was learned about the levels.
          expect(asked(engine, "nightly").nightTs).toBeNull()
        }
      )

      it("says that it stands on the fixed numbers while the coin has no night", () => {
        for (const known of [undefined, { ...nightly, nights: {} }])
          expect(asked(knowing(known), "nightly", "window")).toMatchObject({
            nightTs: null,
          })
      })

      it("changes nothing for anybody who does not ask for them", () => {
        const engine = knowing(nightly)
        const before = asked(engine)
        expect(before.model).toBeGreaterThan(0)
        const other = asked(engine, undefined, "window")
        expect(other.model).not.toBe(before.model)
        expect(asked(engine)).toEqual(before)
        expect(engine.read(at(200))).toEqual(knowing(nightly).read(at(200)))
      })
    })

    it("takes up a new night while it runs", () => {
      const engine = following()
      engine.update({ nightly })
      expect(oddsOf(engine, "nightly").nightTs).toBe(midnight)
      const before = oddsOf(engine, "nightly").model
      const again = nightOf(midnight, 1.4)
      engine.update({ nightly: { ...nightly, nights: { BTC: [again] } } })
      expect(oddsOf(engine, "nightly").model).not.toBe(before)
    })
  })

  describe("the dollars of big orders", () => {
    const { ticker } = window
    const bigNet = (engine: Engine, seconds: number, span = 60) =>
      engine.view(ticker, at(seconds))?.past.bigNet(span)
    /** Kalshi confirms its prices every second for as long as it is there. */
    const alive = (engine: Engine, from: number, to: number) =>
      play(engine, ...range(from, to).map((s) => quote(s, 60, 61)))
    /** 60,000 contracts of YES at 50¢. */
    const whale = (seconds: number) => print(at(seconds), "yes", 50, 60_000)

    it("are not known while nobody has said a word about the trades", () => {
      const engine = start()
      play(engine, hello(0), markets(window))
      alive(engine, 0, 30)
      // Asked for, and no answer yet. Later, no answer at all.
      expect(bigNet(engine, 5)).toBeNull()
      expect(bigNet(engine, 30)).toBeNull()
      play(engine, trades([], { [ticker]: OPEN }))
      // Now somebody has looked, and nobody has traded: that is a number.
      expect(bigNet(engine, 30)).toBe(0)
      play(engine, trades([whale(31)]))
      expect(bigNet(engine, 32)).toBe(30_000 * DOLLAR)
    })

    it("are not known once Kalshi has gone quiet", () => {
      const engine = start()
      play(engine, hello(0), markets(window), quote(10, 60, 61))
      play(engine, trades([whale(5)], { [ticker]: OPEN }))
      expect(bigNet(engine, 25)).toBe(30_000 * DOLLAR)
      // Nobody has vouched for the trades for more than 15 seconds: people may have traded since.
      expect(bigNet(engine, 25.001)).toBeNull()
      expect(bigNet(engine, 600, 900)).toBeNull()
    })

    it("are not known over a stretch with missing trades", () => {
      const engine = start()
      // The page was opened 100 seconds into the window.
      play(engine, hello(100), markets(window))
      alive(engine, 100, 200)
      play(engine, trades([whale(110)]))
      const { flowFrom } = current(engine.read(at(120)).desk)
      expect(flowFrom).toBe(at(100))
      // The last 20 seconds are all there. The last 60 reach back before the page was opened.
      expect(bigNet(engine, 120, 20)).toBe(30_000 * DOLLAR)
      expect(bigNet(engine, 120, 21)).toBeNull()
      expect(bigNet(engine, 120, 60)).toBeNull()
      // A minute later the last 60 seconds are known, and the big order is older than that.
      expect(bigNet(engine, 171, 60)).toBe(0)
      // Kalshi hands in what was missing.
      play(engine, trades([whale(50)], { [ticker]: OPEN }))
      expect(bigNet(engine, 120, 60)).toBe(30_000 * DOLLAR)
      expect(bigNet(engine, 120, 900)).toBe(60_000 * DOLLAR)
    })

    it("are zero before the window opens, when nothing can have traded", () => {
      const engine = start()
      play(engine, hello(0), markets(window, nextWindow), quote(1, 60, 61))
      const view = engine.view(nextWindow.ticker, at(2))
      expect(view?.past.bigNet(60)).toBe(0)
    })

    it("say what the desk says about the same window", () => {
      const engine = start()
      play(engine, hello(100), markets(window))
      alive(engine, 100, 160)
      for (const seconds of [101, 116, 130]) {
        const { flowState } = current(engine.read(at(seconds)).desk)
        expect(flowState === "none" || flowState === "some").toBe(false)
        expect(bigNet(engine, seconds, 1)).toBeNull()
      }
      play(engine, trades([whale(131)]))
      const { flow, flowState } = current(engine.read(at(140)).desk)
      expect(flowState).toBe("some")
      // 60,000 contracts at 50¢ can win $30,000 at most: a mega order.
      expect(flow?.minute.tiers.mega.yes).toBe(30_000 * DOLLAR)
      expect(bigNet(engine, 140, 30)).toBe(30_000 * DOLLAR)
    })
  })

  it("tells what the odds rest on, to be saved with them", () => {
    const engine = start()
    play(engine, hello(200), markets(window), tick(200, 50_050))
    play(engine, quote(200, 50, 51))
    const features = engine.features(window.ticker, at(200)) ?? []
    expect(features).toHaveLength(FEATURES.length)
    const said = (name: (typeof FEATURES)[number]) =>
      features[FEATURES.indexOf(name)] ?? NaN
    expect(said("market_odds")).toBeCloseTo(Math.log(0.505 / 0.495) / 4, 10)
    const { model } = current(engine.read(at(200)).desk).score
    expect(model).toBeGreaterThan(0.505)
    expect(said("model_gap")).toBeGreaterThan(0)
    expect(engine.features("SOMETHING-ELSE", at(200))).toBeNull()
  })

  it("does not take part of a minute for a whole one", () => {
    const engine = start()
    play(engine, hello(200), markets(window))
    play(engine, trades([print(at(210), "yes", 50, 60_000)]))
    const whaleFlowAt = (seconds: number, isAlive = true) => {
      play(engine, tick(seconds, 50_050))
      // Kalshi vouches for its trades with every price it confirms.
      if (isAlive) play(engine, quote(seconds, 50, 51))
      const features = engine.features(window.ticker, at(seconds))
      return features?.[FEATURES.indexOf("whale_flow")]
    }
    // Nobody knows what was traded before the page was opened.
    expect(whaleFlowAt(259)).toBe(0)
    expect(whaleFlowAt(260)).toBeGreaterThan(0)
    // Nor what was traded since Kalshi went quiet, however much it was before.
    play(engine, trades([print(at(262), "yes", 50, 60_000, { id: "late" })]))
    expect(whaleFlowAt(275, false)).toBeGreaterThan(0)
    expect(whaleFlowAt(276, false)).toBe(0)
  })
})

/** These work through a quarter of an hour at a time, which takes a while on a busy machine. */
const SLOW = { timeout: 30_000 }

describe("a made-up day", SLOW, () => {
  const startTs = OPEN - 30 * SECOND
  const setUp = () => {
    const scenario = createScenario({ seed: 5, startTs, rungs: 3 })
    return { scenario, engine: start({ closes: scenario.closes }) }
  }
  /** Both ways to know Bitcoin's price. Only official readings are also measured inside each minute. */
  const SOURCES = ["estimate", "official"] as const
  const priced = (
    events: LiveEvent[],
    source: (typeof SOURCES)[number]
  ): LiveEvent[] =>
    events.map((event) =>
      event.type === "index"
        ? { ...event, tick: { ...event.tick, source } }
        : event
    )

  it("gets a whole window right", () => {
    const { scenario, engine } = setUp()
    const alerts: Alert[] = []
    const prints: Print[] = []
    const specs = new Map<string, MarketSpec>()
    /** Kalshi's odds by contract and second. */
    const market = new Map<string, number | null>()
    const averages = new Map<string, number>()
    const gaps: number[] = []
    let desk: Desk
    do {
      let index = 0
      for (const event of scenario.next()) {
        engine.push(event)
        if (event.type === "prints") prints.push(...event.prints)
        if (event.type === "index") index = event.tick.value
        if (event.type === "markets")
          for (const spec of event.markets) specs.set(spec.ticker, spec)
        if (event.type === "quotes")
          for (const quote of event.quotes)
            market.set(quote.ticker + quote.ts, impliedOdds(quote))
      }
      const reading = engine.read(scenario.now)
      desk = reading.desk
      alerts.push(...reading.alerts)

      const { spec, path, flow, flowFrom, score, settling } = current(desk)
      const { ticker, openTs, closeTs } = spec
      expect(openTs).toBe(Math.floor(desk.ts / (15 * MINUTE)) * 15 * MINUTE)
      expect(desk.index?.value).toBe(index)
      expect(path.at(-1)).toMatchObject({ ts: desk.ts, index })
      if (score.model !== null && score.market !== null)
        gaps.push(Math.abs(score.model - score.market))
      if (settling && closeTs - desk.ts === SECOND)
        averages.set(ticker, (settling.average * 59 + index) / 60)

      // Ten seconds before every close: the whole window, second by second and dollar by dollar.
      if (openTs < OPEN || closeTs - desk.ts !== 10 * SECOND) continue
      expect(path).toHaveLength(891)
      expect(path.every(({ model }) => model !== null)).toBe(true)
      expect(path.map((point) => point.market)).toEqual(
        path.map(({ ts }) => market.get(ticker + ts))
      )
      expect(flowFrom).toBeNull()
      const paid = prints
        .filter((one) => one.ticker === ticker)
        .map(({ price, qty, taker }) =>
          taker === "yes" ? price * qty : (10_000 - price) * qty
        )
      if (!flow) throw new Error("an open window has flow")
      const { tiers, tailCost } = flow.all
      const spent = Object.values(tiers).map(({ yes, no }) => yes + no)
      expect(sum(spent) + tailCost).toBe(sum(paid))
    } while (desk.ts < at(910))

    const results = alerts.flatMap((alert) =>
      alert.kind === "settled" ? [alert] : []
    )
    expect(results.map(({ spec }) => spec.openTs)).toEqual([at(-900), at(0)])
    for (const { spec, result } of results) {
      expect(result).toBe(specs.get(spec.ticker)?.result)
      // The average as it was a second before the end, with one more reading like the last one.
      const settledAt = specs.get(spec.ticker)?.settledAt ?? 0
      const average = averages.get(spec.ticker) ?? settledAt
      expect(Math.abs(average - settledAt)).toBeLessThan(1)
    }
    expect(averages.size).toBe(1)
    expect(
      alerts.flatMap((alert) =>
        alert.kind === "opened" ? [alert.spec.openTs] : []
      )
    ).toEqual([at(0), at(900)])
    // The made-up prices are the true odds give or take a cent, and ours come close.
    expect(gaps.length).toBeGreaterThan(700)
    expect(sum(gaps) / gaps.length).toBeLessThan(0.04)
    expect(desk.feeds[0]?.note).toContain("Made-up")
  })

  it.each(SOURCES)(
    "does not look ahead (%s): later events change nothing that was shown before",
    (source) => {
      const { scenario, engine } = setUp()
      const other = setUp().engine
      /** The same day, with another future after `turn`. The minute that is running then ends five seconds later. */
      const turn = at(835)
      const altered = (event: LiveEvent): LiveEvent =>
        event.type === "index"
          ? {
              ...event,
              tick: { ...event.tick, value: event.tick.value * 1.01 },
            }
          : event.type === "quotes"
            ? quote((scenario.now - OPEN) / SECOND, 98, 99)
            : event
      const shown: { desk: Desk; copy: Desk }[] = []
      while (scenario.now < at(890)) {
        const events = priced(scenario.next(), source)
        const isLater = scenario.now > turn
        play(engine, ...events)
        play(
          other,
          ...events.map((event) => (isLater ? altered(event) : event))
        )
        if (scenario.now % (30 * SECOND) !== 0) continue
        const { desk } = engine.read(scenario.now)
        const its = other.read(scenario.now).desk
        if (!isLater) expect(its).toEqual(desk)
        shown.push({ desk, copy: JSON.parse(JSON.stringify(desk)) as Desk })
      }
      const ends = [engine, other].map(
        (one) => current(one.read(at(890)).desk).path
      )
      const upTo = (path: (typeof ends)[number] = []) =>
        path.filter(({ ts }) => ts <= turn)
      expect(ends[0]).not.toEqual(ends[1])
      expect(upTo(ends[0])).toHaveLength(836)
      expect(upTo(ends[0])).toEqual(upTo(ends[1]))
      // What was handed out is never edited afterwards.
      for (const { desk, copy } of shown) expect(desk).toEqual(copy)
    }
  )

  it.each(SOURCES)(
    "answers for an earlier moment (%s) as if nothing had happened since",
    (source) => {
      const { scenario, engine } = setUp()
      const then = setUp().engine
      const moment = at(835)
      while (scenario.now < at(890)) {
        const events = priced(scenario.next(), source)
        play(engine, ...events)
        if (scenario.now <= moment) play(then, ...events)
      }
      const [now, before] = [engine, then].map((one) => one.read(moment).desk)
      expect(now?.index).toEqual(before?.index)
      expect(now?.current?.fair).toEqual(before?.current?.fair)
      expect(now?.current?.settling).toEqual(before?.current?.settling)
      expect(now?.current?.path.map(({ model }) => model)).toEqual(
        before?.current?.path.map(({ model }) => model)
      )
      expect(now?.current?.flow).toEqual(before?.current?.flow)
    }
  )
})

describe("cost", SLOW, () => {
  /** Processor time used so far, in milliseconds. A clock would also count what other programs take. */
  function cpuTime(): number {
    const { process } = globalThis as unknown as {
      process: { cpuUsage(): { user: number; system: number } }
    }
    const { user, system } = process.cpuUsage()
    return (user + system) / 1_000
  }

  it("takes a small part of one core with 60 contracts and 1,000 events a second", () => {
    const scenario = createScenario({ seed: 8, startTs: OPEN, rungs: 14 })
    const engine = start({ closes: scenario.closes, ...proven })
    play(engine, ...scenario.next())
    const { current: window, next, hours } = engine.read(scenario.now).desk
    const views = hours.flatMap(({ above, ranges }) => [...above, ...ranges])
    expect(views.length + (window ? 1 : 0) + (next ? 1 : 0)).toBeGreaterThan(58)
    const ticker = window?.spec.ticker

    /** A second as the socket delivers it: each change on its own, and four reads. */
    function second(): number {
      const events = scenario.next()
      const quotes = events.flatMap((event) =>
        event.type === "quotes" ? event.quotes : []
      )
      const changes = Array.from({ length: 1_000 }, (_, i): LiveEvent => {
        const ts = scenario.now + i
        const quote = quotes[i % quotes.length]
        if (i % 10 === 0) return trades([print(ts, "yes", 50, 5, { ticker })])
        return quote
          ? { type: "quotes", quotes: [{ ...quote, ts }] }
          : { type: "bye", reason: "" }
      })
      const from = cpuTime()
      play(engine, ...events)
      for (let quarter = 1; quarter <= 4; quarter++) {
        play(engine, ...changes.slice(quarter * 250 - 250, quarter * 250))
        engine.read(scenario.now + quarter * 250)
      }
      return cpuTime() - from
    }
    // The usual second counts, not the one in which the memory was tidied up.
    const costs = range(1, 61)
      .map(second)
      .sort((a, b) => a - b)
    expect(costs[30]).toBeLessThan(50)
  })
})
