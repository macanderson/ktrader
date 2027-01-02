/**
 * Turns the live stream into one picture of the market: the coin's price, both
 * sets of odds for every contract, who is buying, and what deserves an alert.
 * One engine follows one coin: its index and the markets about it.
 *
 * The browser worker, the scheduled jobs and the bot push the same events and
 * read the same numbers. The engine has no clock. Every question comes with the
 * time it is asked at, and nothing dated later goes into the answer.
 */
import { score, stakeOf, THRESHOLDS } from "../decide"
import type { ScoreInputs } from "../decide"
import type {
  Alert,
  ContractView,
  Desk,
  IndexView,
  PathPoint,
  Settling,
  WindowView,
} from "../desk"
import type { MarketView, OddsBasis } from "../engine"
import { SIZE_TIERS } from "../flow"
import type { ParentOrder } from "../flow"
import { buildFeatures } from "../learning/features"
import { combine, trustAt } from "../learning/trust"
import type { Learned } from "../learning/trust"
import {
  confirmedTs,
  endingOf,
  impliedOdds,
  isOlder,
  quoteAge,
} from "../market"
import type { Book, IndexTick, MarketSpec, Quote, Side } from "../market"
import type { CalendarEvent } from "../news"
import { planOf } from "../plan"
import { fairValue } from "../pricing/fair-value"
import type { Tails } from "../pricing/fair-value"
import { nightAt } from "../pricing/nightly"
import type { ModelNight, NightlyNumbers } from "../pricing/nightly"
import { forecastAverage, settling } from "../pricing/settlement"
import type { AverageForecast } from "../pricing/settlement"
import type { FairValue } from "../score"
import { returnVariance } from "../pricing/volatility"
import type { MinuteClose } from "../pricing/volatility"
import { BITCOIN, coinOf, modelOf } from "../pricing/volatility-coins"
import type { FeedHealth, FeedMode, LiveEvent } from "../stream"
import type { TradingHours } from "../trading-hours"
import { PRICE_ONE } from "../units"
import type { Micros } from "../units"
import { createAlertTracker } from "./alerts"
import { createCoinPrice, READING_MS } from "./coin-price"
import { isQuiet, nextEvent } from "./calendar"
import { hourView, QUOTE_MS } from "./hour"
import { createRecent } from "./recent"
import type { Recent } from "./recent"
import { sizesOf } from "./risk-profile"
import type { Sizing } from "./risk-profile"
import { createTrades } from "./trades"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const WINDOW = 15 * MINUTE

/** An order that comes in later than this, with the trades from before the page was opened, is not news. */
const NEWS_MS = 30 * SECOND
/** With more seconds missing than this, the settlement average so far is a guess. */
const MOST_MISSING = 5

export type EngineSettings = Sizing

export interface EngineInputs {
  /**
   * The coin whose index and markets this engine follows, by its symbol: "ETH".
   * Left out it is Bitcoin. It is set once, and `update` does not change it. A coin
   * without numbers of its own (`modelOf`) has its price followed and gets no odds:
   * `modelProblem` says that in words.
   */
  coin?: string
  /** When the price of the coin is made: `tradingHours` of its row. Left out it is around the clock. Set once, like `coin`. */
  tradingHours?: TradingHours
  /** The coin at the end of every minute, oldest first. Odds need at least the last 24 hours of trading. */
  closes: readonly MinuteClose[]
  /** What results have taught about our own odds, by series. Without it only Kalshi's price counts. */
  learned: Readonly<Record<string, Learned>>
  /** What is learned every night, for the rules whose odds go by it. The desk never does. */
  nightly?: NightlyNumbers
  events: readonly CalendarEvent[]
  settings: EngineSettings
}

export interface Reading {
  desk: Desk
  alerts: Alert[]
  /** Orders completed since the last read, oldest first. One that turns out to be larger comes again with the same id. */
  orders: ParentOrder[]
}

/** One contract as a trading rule sees it, before what the account holds there. */
export type LiveView = Omit<MarketView, "position" | "orders"> & {
  /** Midnight UTC of the night whose numbers the odds were made with. Null when they are the coin's fixed ones. */
  nightTs?: number | null
}

export interface Engine {
  push(event: LiveEvent): void
  /** Replaces what is given and keeps the rest. A new history is added to what was seen live. */
  update(inputs: Partial<EngineInputs>): void
  read(now: number): Reading
  /**
   * One contract as a trading rule sees it. Use it before the next `push`. Null when it is not followed.
   *
   * @param numbers Where the numbers behind the odds come from (`numbersOf` a rule). With "nightly" the
   *   fixed ones stand in, with the trust that belongs to them, until there is a night for the coin and
   *   something was learned from the odds that it gives. `nightTs` says which ones it was.
   * @param tails Whose tails the odds have (`tailsOf` a rule). Left out, those of the contract's own kind.
   *   With them there are no blended odds, because nothing was learned from odds with other tails. So the
   *   nights are asked for nothing but the odds, and they need nothing to be learned either.
   */
  view(
    ticker: string,
    now: number,
    numbers?: "nightly",
    tails?: Tails
  ): LiveView | null
  /** What the odds of one contract rest on, to save with a prediction. Null without odds of our own. */
  features(ticker: string, now: number): number[] | null
}

/** One contract at one moment. */
interface Assessment {
  view: ContractView
  /** The last window's move, for a 15-minute contract. */
  lastWindowSd: number | null
  /** False when our own odds rest on an old price of the coin, or on that of a single exchange. */
  isSound: boolean
  basis: OddsBasis | null
}

export function createEngine(inputs: EngineInputs): Engine {
  let { learned, nightly, events, settings } = inputs
  const coin = inputs.coin ?? BITCOIN
  const price = createCoinPrice(modelOf(coin), inputs.tradingHours)
  const trades = createTrades()
  const alerts = createAlertTracker()

  let mode: FeedMode | null = null
  let feeds: FeedHealth[] = []
  let specs = new Map<string, MarketSpec>()
  const quotes = new Map<string, Quote>()
  const books = new Map<string, Book>()
  /** The middle of each contract's spread, second by second. NaN while one side was missing. */
  const middles = new Map<string, Recent>()
  /** The side of each contract's last plan. A pick holds until the odds or the price have clearly moved. */
  const sides = new Map<string, Side>()
  /** Results that came in since the last read. */
  let settled: MarketSpec[] = []
  /** Time of the newest event. */
  let newestTs = 0
  /**
   * How far the clock of the index is ahead of the one that `now` comes from. The
   * readings are looked up by their own clock, or one that seems to come from
   * the future would hide behind an older one. Minus infinity while nobody
   * knows: then there is no reading.
   */
  let indexAheadMs = 0
  /** The last sign of life from Kalshi's side. The exchanges can go on without it. */
  let kalshiTs = 0
  /** The window on the chart: the coin's price and our own odds by the second, as they were known then. */
  let chart = {
    openTs: 0,
    points: new Map<number, Omit<PathPoint, "market">>(),
  }

  const windowAt = (ts: number): MarketSpec | undefined =>
    [...specs.values()].find(
      ({ kind, openTs, closeTs }) =>
        kind === "updown" && openTs <= ts && ts < closeTs
    )

  function middleAt(ticker: string, ts: number): number | null {
    const middle = middles.get(ticker)?.at(ts) ?? NaN
    return Number.isNaN(middle) ? null : middle
  }

  function forecastAt(
    closeTs: number,
    ts: number,
    nights?: readonly ModelNight[]
  ): AverageForecast | null {
    const volatility = price.volatility(ts, nights)
    return (
      volatility && forecastAverage(price.settlement(closeTs, ts), volatility)
    )
  }

  /** Our own odds of one contract. The index of this engine's coin says nothing about a market on another one. */
  const fairOf = (
    spec: MarketSpec,
    forecast: AverageForecast | null,
    tails?: Tails
  ): FairValue | null =>
    forecast && coinOf(spec) === coin ? fairValue(spec, forecast, tails) : null

  function push(event: LiveEvent): void {
    switch (event.type) {
      case "hello":
        mode = event.mode
        // Not the later of the two: a wrong date can be the reason for a new start.
        newestTs = kalshiTs = event.now
        quotes.clear()
        books.clear()
        trades.interrupt(event.now)
        break
      case "markets":
        follow(event.markets)
        break
      case "quotes":
        event.quotes.forEach(addQuote)
        break
      case "book":
        addBook(event.book)
        break
      case "prints":
        trades.add(event.prints, event.completeFrom, event.readAt)
        break
      case "index":
        // Another coin's index says nothing here, however close the two prices are.
        if ((event.coin ?? BITCOIN) === coin) addTick(event.tick)
        break
      case "health":
        feeds = event.feeds
        break
      case "bye":
        break
    }
  }

  function follow(markets: readonly MarketSpec[]): void {
    for (const spec of markets) {
      const before = specs.get(spec.ticker)
      if (before && endingOf(before) === null && endingOf(spec) !== null)
        settled.push(spec)
    }
    specs = new Map(markets.map((spec) => [spec.ticker, spec]))
    for (const map of [quotes, books, middles, sides])
      for (const ticker of map.keys())
        if (!specs.has(ticker)) map.delete(ticker)
    trades.follow(markets, newestTs)
  }

  function addQuote(quote: Quote): void {
    const { ticker, ts, bid, ask } = quote
    const last = quotes.get(ticker)
    if (!specs.has(ticker) || (last && isOlder(quote, last))) return
    newestTs = Math.max(newestTs, ts)
    kalshiTs = Math.max(kalshiTs, ts)
    quotes.set(ticker, quote)
    const middle = middles.get(ticker) ?? createRecent()
    middles.set(ticker, middle)
    middle.add({
      ts,
      value: bid === null || ask === null ? NaN : (bid + ask) / 2,
    })
  }

  function addBook(book: Book): void {
    const { ticker, ts } = book
    if (specs.has(ticker) && ts >= (books.get(ticker)?.ts ?? 0))
      books.set(ticker, book)
  }

  function addTick(tick: IndexTick): void {
    // Also of a reading that is here already: its proof can have been taken back.
    indexAheadMs = tick.provenTs === 0 ? -Infinity : tick.ts - confirmedTs(tick)
    // Our own clock dates the estimates, so the ones before this say nothing any more either.
    if (tick.source === "estimate" && tick.provenTs === 0) {
      price.dropEstimates()
      return
    }
    if (!price.add(tick)) return
    newestTs = Math.max(newestTs, tick.ts)
    const window = windowAt(tick.ts)
    if (!window || window.openTs < chart.openTs) return
    if (window.openTs > chart.openTs) {
      chart = { openTs: window.openTs, points: new Map() }
      // Some of its readings can be older than the list of contracts.
      for (let ts = window.openTs; ts < tick.ts; ts += SECOND) draw(window, ts)
    }
    draw(window, tick.ts)
  }

  /** Puts one second on the chart, if there is a reading that counts. */
  function draw(window: MarketSpec, ts: number): void {
    const second = Math.floor(ts / SECOND) * SECOND
    const reading = price.latest(second + SECOND - 1)
    if (!reading || reading.ts < second) return
    const forecast = forecastAt(window.closeTs, reading.ts)
    chart.points.set(second, {
      ts: reading.ts,
      index: reading.value,
      model: fairOf(window, forecast)?.yes ?? null,
    })
  }

  function addHistory(closes: readonly MinuteClose[]): void {
    const hadOdds = price.volatility(newestTs) !== null
    price.addHistory(closes)
    const window = windowAt(newestTs)
    if (window?.openTs !== chart.openTs) return
    // Fills the minutes nobody watched. What was on the chart stays as it was shown.
    for (let ts = window.openTs; ts <= newestTs; ts += SECOND)
      if (!hadOdds || !chart.points.has(ts)) draw(window, ts)
  }

  /** How late the numbers were that a decision at `now` rests on. */
  function lateness(
    ticker: string,
    fair: FairValue | null,
    now: number
  ): Pick<MarketView, "indexDelayMs" | "indexTs" | "minuteAgeMs"> {
    const quote = quotes.get(ticker)
    const minute = price.volatility(now + indexAheadMs)?.last
    const isProven = (dated: Pick<Quote, "provenTs">): boolean =>
      dated.provenTs !== 0
    return {
      // Both moments were put on our clock by the same comparison, so its error drops out.
      indexDelayMs:
        fair && quote && isProven(fair) && isProven(quote)
          ? Math.round(confirmedTs(quote) - confirmedTs(fair))
          : null,
      indexTs: fair && isProven(fair) ? Math.round(confirmedTs(fair)) : null,
      minuteAgeMs: fair && minute ? Math.round(fair.ts - minute.ts) : null,
    }
  }

  /** @param now By the clock of the index. */
  function indexAt(now: number): IndexView | null {
    const reading = price.latest(now)
    if (!reading || now - reading.ts > READING_MS) return null
    const { ts, value, source } = reading
    const volatility = price.volatility(now)
    const since = (then: number | null): number | null =>
      then === null ? null : value - then
    return {
      ts,
      value,
      source,
      change1m: since(price.at(ts - MINUTE)),
      change1h: since(price.at(ts - HOUR) ?? price.closeBefore(ts - HOUR)),
      sd15m:
        volatility &&
        value * Math.sqrt(returnVariance(volatility, ts, ts + WINDOW)),
    }
  }

  /**
   * The coin's nights, once there is one for `now` and the odds that they give have been
   * learned from. With `tails` nobody blends the odds, so nothing has to be learned.
   */
  function nightsFor(
    { seriesTicker }: MarketSpec,
    now: number,
    tails?: Tails
  ): readonly ModelNight[] | undefined {
    const isReady = tails !== undefined || nightly?.learned[seriesTicker]
    const nights = isReady ? nightly?.nights[coin] : undefined
    return nights && nightAt(nights, now + indexAheadMs) ? nights : undefined
  }

  /**
   * Scores contracts at one moment. With `nights` the odds rest on their numbers and on
   * the trust that belongs to them. With `tails` there are only our own odds, with these tails.
   */
  function assessor(
    now: number,
    nights?: readonly ModelNight[],
    tails?: Tails
  ) {
    const indexNow = now + indexAheadMs
    const index = indexAt(indexNow)
    const newsWindow = isQuiet(events, now)
    const sizes = sizesOf(settings)
    /** One exchange alone can be wrong without anyone noticing. */
    const isConfirmed = price.latest(indexNow)?.venues !== 1
    const ordinary = modelOf(coin)?.ordinaryMove
    const liveliness =
      index?.sd15m && ordinary ? index.sd15m / index.value / ordinary : null
    const lessons = (nights && nightly?.learned) ?? learned
    const trusts = new Map(
      Object.entries(lessons).map(([series, known]) => [
        series,
        trustAt(known, now),
      ])
    )
    const forecasts = new Map<number, AverageForecast | null>()

    /** Contracts that close together share a forecast, so their odds never contradict each other. */
    function forecast(closeTs: number): AverageForecast | null {
      const known = forecasts.get(closeTs)
      if (known !== undefined) return known
      const made = index && forecastAt(closeTs, indexNow, nights)
      forecasts.set(closeTs, made)
      return made
    }

    /** `atRisk` is money that goes into other contracts with the same closing time. */
    function assess(spec: MarketSpec, atRisk: Micros = 0): Assessment {
      const { ticker, seriesTicker, kind, openTs, closeTs } = spec
      const last = quotes.get(ticker) ?? null
      const quote = last && quoteAge(last, now) <= QUOTE_MS ? last : null
      const market = quote && impliedOdds(quote)
      const fair = fairOf(spec, forecast(closeTs), tails)
      const isSound =
        fair !== null &&
        isConfirmed &&
        now - confirmedTs(fair) <= THRESHOLDS.maxIndexAgeMs
      const trust = trusts.get(seriesTicker) ?? []
      const combined =
        fair && market !== null && tails === undefined
          ? combine(trust, spec, now, fair.yes, market)
          : null
      const known: ScoreInputs = {
        now,
        spec,
        // An old price is another reason to wait than no price at all.
        quote: last,
        fair,
        blended: combined?.odds ?? null,
        modelWeight: combined?.share ?? 0,
        oddsError: isSound && combined ? combined.error : null,
        newsWindow,
        ...sizes,
        atRisk,
      }
      return {
        view: {
          spec,
          quote,
          fair,
          score: { ...score(known), market },
          plan: planOf(known, sides.get(ticker)),
        },
        lastWindowSd:
          kind === "updown" ? price.windowBefore(openTs, nights) : null,
        isSound,
        basis: fair && {
          ...{ mean: fair.expected, sd: fair.sd, market },
          share: combined?.share ?? 0,
          error: combined?.error ?? null,
          liveliness,
        },
      }
    }

    /**
     * Contracts that close together are paid for from one bankroll.
     * The best trade is served first. What is left for the others can be too little.
     */
    function look(contracts: readonly MarketSpec[]): Map<string, ContractView> {
      const views = contracts.map((spec) => assess(spec).view)
      const found = new Map(views.map((view) => [view.spec.ticker, view]))
      const atRisk = new Map<number, Micros>()
      const trades = views.flatMap(({ spec, score: { verdict } }) =>
        verdict.kind === "trade" ? [{ spec, edge: verdict.edge }] : []
      )
      for (const { spec } of trades.sort((a, b) => b.edge - a.edge)) {
        const before = atRisk.get(spec.closeTs) ?? 0
        const { view } = assess(spec, before)
        found.set(spec.ticker, view)
        atRisk.set(spec.closeTs, before + stakeOf(view.score.verdict, spec))
      }
      return found
    }

    function featuresOf(spec: MarketSpec): number[] | null {
      const { view, lastWindowSd } = assess(spec)
      const { quote, fair } = view
      // Part of a minute would look like a whole one with fewer trades, and so would an outage.
      const isFlowKnown =
        trades.state(spec.ticker, now, kalshiTs) === "known" &&
        (trades.missingBefore(spec) ?? 0) <= now - MINUTE
      return (
        fair &&
        buildFeatures({
          ts: now,
          spec,
          quote: quote ?? { bid: null, ask: null },
          fair,
          index: (secondsAgo) => price.at(indexNow - secondsAgo * SECOND),
          sd15m: index?.sd15m ?? null,
          lastWindowSd,
          flow: isFlowKnown ? trades.stats(spec.ticker, MINUTE, now) : null,
        })
      )
    }
    return { index, newsWindow, forecast, assess, look, featuresOf }
  }

  /** The last minute so far, with `now` by the clock of the index. Seconds missing at its end count like a hole in the middle, or the average would stand still unnoticed. */
  function settlingAt(
    { closeTs, floorStrike }: MarketSpec,
    now: number
  ): Settling | null {
    const known = settling(price.settlement(closeTs, now), floorStrike)
    const passed = 60 - Math.ceil((closeTs - now) / SECOND)
    return known && passed - known.readings <= MOST_MISSING ? known : null
  }

  /** A window's trades by order size, or why nobody can tell. No word about them is not the same as no trades. */
  function flowOf(
    spec: MarketSpec,
    now: number
  ): Pick<WindowView, "flow" | "flowFrom" | "flowState"> {
    const { ticker, openTs } = spec
    if (now < openTs)
      return { flow: null, flowFrom: null, flowState: "not_open" }
    const flowFrom = trades.missingBefore(spec)
    const state = trades.state(ticker, now, kalshiTs)
    if (state !== "known") return { flow: null, flowFrom, flowState: state }
    const stats = (spanMs: number) => trades.stats(ticker, spanMs, now)
    const [minute, five, all] = [stats(MINUTE), stats(5 * MINUTE), stats(0)]
    if (!minute || !five || !all)
      return { flow: null, flowFrom, flowState: "unknown" }
    const isTraded = SIZE_TIERS.some((tier) => all.tiers[tier].orders > 0)
    return {
      flow: { minute, five, all },
      flowFrom,
      flowState: isTraded ? "some" : "none",
    }
  }

  /**
   * What big orders spent on YES minus NO in the last `seconds`. Null where
   * `flowOf` would not vouch for the trades either, and when the stretch reaches
   * back to before the trades are complete.
   */
  function bigNetOf(
    spec: MarketSpec,
    seconds: number,
    now: number
  ): Micros | null {
    const { ticker, openTs } = spec
    // Nothing can have traded in a contract that has not opened.
    if (now < openTs) return 0
    if (trades.state(ticker, now, kalshiTs) !== "known") return null
    const missingBefore = trades.missingBefore(spec)
    if (missingBefore !== null && now - seconds * SECOND < missingBefore)
      return null
    return trades.bigNet(ticker, seconds, now)
  }

  function windowView(view: ContractView, now: number): WindowView {
    const { ticker, openTs } = view.spec
    const points = chart.openTs === openTs ? [...chart.points.values()] : []
    return {
      ...view,
      path: points
        .filter(({ ts }) => ts <= now + indexAheadMs)
        .sort((a, b) => a.ts - b.ts)
        .map((point) => {
          // Kalshi's last price of the same second.
          const second = Math.floor(point.ts / SECOND) * SECOND
          const middle = middleAt(ticker, second + SECOND - 1)
          return { ...point, market: middle && middle / PRICE_ONE }
        }),
      settling: settlingAt(view.spec, now + indexAheadMs),
      book: view.quote && (books.get(ticker) ?? null),
      ...flowOf(view.spec, now),
    }
  }

  function read(now: number): Reading {
    const { index, newsWindow, forecast, look } = assessor(now)
    const open = [...specs.values()]
      .filter(({ closeTs }) => closeTs > now)
      .sort((a, b) => a.closeTs - b.closeTs)
    const windows = open.filter(({ kind }) => kind === "updown")
    const live = windows.find(({ openTs }) => openTs <= now)
    const later = windows.find(({ openTs }) => openTs > now)
    const hourly = open.filter(
      ({ kind }) => kind === "above" || kind === "range"
    )
    const closings = [...new Set(hourly.map(({ closeTs }) => closeTs))].slice(
      0,
      2
    )
    const views = look([
      ...[live, later].flatMap((spec) => spec ?? []),
      ...hourly.filter(({ closeTs }) => closings.includes(closeTs)),
    ])
    for (const [ticker, { plan }] of views)
      if (plan) sides.set(ticker, plan.side)
    const windowOf = (spec: MarketSpec | undefined): WindowView | null => {
      const view = spec && views.get(spec.ticker)
      return view ? windowView(view, now) : null
    }
    const hours = closings.map((closeTs) =>
      hourView(
        closeTs,
        [...views.values()].filter(({ spec }) => spec.closeTs === closeTs),
        forecast(closeTs),
        now
      )
    )

    const desk: Desk = {
      ts: now,
      mode,
      index,
      current: windowOf(live),
      next: windowOf(later),
      hours,
      nextEvent: nextEvent(events, now),
      quiet: newsWindow,
      feeds,
    }
    const orders = trades.completed(now)
    const recent = orders.filter(({ ts }) => now - ts <= NEWS_MS)
    const news = alerts.update(desk, { orders: recent, settled })
    settled = []
    return { desk, alerts: news, orders }
  }

  addHistory(inputs.closes)
  return {
    push,
    update(change) {
      if (change.closes) addHistory(change.closes)
      learned = change.learned ?? learned
      nightly = change.nightly ?? nightly
      events = change.events ?? events
      settings = change.settings ?? settings
    },
    read,
    view(ticker, now, numbers, tails) {
      const spec = specs.get(ticker)
      if (!spec) return null
      const nights = numbers && nightsFor(spec, now, tails)
      const { newsWindow, assess } = assessor(now, nights, tails)
      const { view, lastWindowSd, isSound, basis } = assess(spec)
      const { score } = view
      const quote = quotes.get(ticker)
      return {
        ts: now,
        spec,
        bid: quote?.bid ?? null,
        ask: quote?.ask ?? null,
        bidQty: quote?.bidQty ?? 0,
        askQty: quote?.askQty ?? 0,
        quoteAgeMs: quote ? quoteAge(quote, now) : Infinity,
        ...lateness(ticker, view.fair, now),
        model: isSound ? score.model : null,
        blended: isSound ? score.blended : null,
        basis,
        minuteTs: price.volatility(now + indexAheadMs, nights)?.last.ts ?? null,
        nightTs: nightAt(nights ?? [], now + indexAheadMs)?.ts ?? null,
        lastWindowSd,
        newsWindow,
        past: {
          mid: (secondsAgo) => middleAt(ticker, now - secondsAgo * SECOND),
          index: (secondsAgo) =>
            price.at(now + indexAheadMs - secondsAgo * SECOND),
          bigNet: (seconds) => bigNetOf(spec, seconds, now),
        },
      }
    },
    features(ticker, now) {
      const spec = specs.get(ticker)
      return spec ? assessor(now).featuresOf(spec) : null
    },
  }
}
