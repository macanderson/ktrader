/**
 * Follows several series of up-or-down contracts at once, behind one stream.
 *
 * A hub is about one series and its coin, and so is an engine: Ether's index says
 * nothing about a contract on Bitcoin. The desk keeps one hub and one engine for
 * every series it follows, and each engine hears its own hub only. Listeners get
 * one stream that reads like a single hub's, so whoever trades on it does not have
 * to know how many hubs there are:
 * - `markets` always lists the contracts of every series that is followed.
 * - Prices, books and trades of every series pass as they come.
 * - After the `hello` of any hub, what the other hubs know comes again, because a
 *   listener forgets what it heard before a `hello`.
 * - The index and the health are those of the home series. A reading of the index
 *   names no coin, and a listener would take another coin's for the home coin's.
 *
 * A coin's contracts are traded on its official index. The prices of the exchanges
 * stand in for it only where that stand-in was checked against results
 * (`estimateChecked` in the coin's row). The engine of any other coin never hears
 * the stand-in, and `problem` says why nothing is opened while the index is away.
 *
 * No hub has the price of an underlying that only a package prices (`PACKAGE_SERIES`).
 * Whoever asks for it hands it over through `hear`.
 */
import { confirmedTs } from "@ktrader/core"
import type {
  Book,
  FeedHealth,
  LiveEvent,
  LiveEventOf,
  MarketSpec,
} from "@ktrader/core"
import { createEngine } from "@ktrader/core/live/engine"
import type { Engine, EngineInputs } from "@ktrader/core/live/engine"
import {
  BITCOIN,
  BITCOIN_15M,
  heardOf,
  seriesWith,
  UPDOWN_SERIES,
} from "@ktrader/kalshi/coins"
import type { UpDownSeries } from "@ktrader/kalshi/coins"

import { INDEX_SILENCE, RATE_SILENCE } from "./health"
import type { Hub, Listener } from "./hub"

/** What is the same for every engine: what was learned, the news and the sizes. The minutes of a coin are its own. */
export type SharedInputs = Omit<EngineInputs, "coin" | "closes">

export interface DeskOptions {
  /** Opens the hub of one series. The desk starts and stops it. */
  openHub(of: UpDownSeries): Hub
  /** What every engine starts with. */
  inputs: SharedInputs
  /** The series that is followed from the first moment to the last. Bitcoin's 15-minute contracts unless told otherwise. */
  home?: UpDownSeries
  /**
   * Hears every reading of the index that an engine goes by, of every coin, before the
   * listeners hear anything of it. They hear the home coin's alone.
   */
  onIndex?(event: LiveEventOf<"index">): void
  /** Hears what every hub says about its feeds, by the series of the hub. The listeners hear the home series' alone. */
  onHealth?(series: string, feeds: readonly FeedHealth[]): void
}

export interface SeriesProblem {
  series: string
  problem: string
}

export interface Desk {
  start(): void
  /** For good: to start again, create a new desk. */
  stop(): void
  /**
   * Follows these series and the home series, and no other: opens what is new
   * and stops what is no longer named. The same list again changes nothing.
   * Gives back the names that no hub delivers.
   */
  follow(series: readonly string[]): string[]
  /** What is followed now, the home series first. */
  followed(): UpDownSeries[]
  /**
   * Takes a price that no hub brings, each newer than the one before. The engine of every series about `event.coin` goes by
   * it, and `onIndex` hears it once, also when no such series is followed.
   */
  hear(event: LiveEventOf<"index">): void
  /** Calls the listener with every event from now on. Returns the way out. */
  on(listener: Listener): () => void
  /** How things stand, for a listener that joins late. Begins with `hello`. */
  snapshot(): LiveEvent[]
  /** Replaces what is given, for the engine of every series. */
  update(change: Partial<SharedInputs>): void
  /** The last hours of one series' coin, minute by minute. Odds need them. */
  addCloses(series: string, closes: EngineInputs["closes"]): void
  /**
   * One contract as a trading rule sees it, from the engine of the hub that lists
   * it. Null for a contract that no hub lists, and while its series has a
   * `problem`: nothing is traded on a price that nobody vouches for.
   */
  view: Engine["view"]
  /** The same whatever the series' problem. For a caller that reads `problem` itself, to go on selling what it holds. */
  viewDespiteProblem: Engine["view"]
  /** The whole order book of one contract at this moment: `Hub.book`. */
  book(ticker: string): Book | null
  /** What the odds of one contract rest on. Null without odds of our own. */
  features(ticker: string, now: number): number[] | null
  /** Why nothing is opened on the contracts of a series right now, as one sentence. Null when nothing is in the way. */
  problem(series: string, now: number): string | null
  /** Every series that has a problem right now. */
  problems(now: number): SeriesProblem[]
}

interface Following {
  of: UpDownSeries
  hub: Hub
  engine: Engine
  /** What the hub listed last, and the tickers in that list. */
  markets: MarketSpec[]
  tickers: ReadonlySet<string>
  /** What the hub last said about its feeds. Null until it has. */
  feeds: FeedHealth[] | null
  /** The time of the last reading of the official index, by our own clock. Null until one has come. */
  officialTs: number | null
  leave(): void
}

/** The up-or-down series whose hub delivers the contracts of `series`. Null when none does. */
const hubOf = (series: string): UpDownSeries | null =>
  heardOf(series) ??
  UPDOWN_SERIES.find((of) => seriesWith(of).includes(series)) ??
  null

/** Whether an event is a price of the coin that the exchanges stand in with. */
const isStandIn = (event: LiveEvent): boolean =>
  event.type === "index" && event.tick.source === "estimate"

export function createDesk(options: DeskOptions): Desk {
  const { home = BITCOIN_15M } = options
  let shared = options.inputs
  let isStarted = false
  const listeners = new Set<Listener>()
  /** By the series of each hub, the home series first. */
  const following = new Map<string, Following>()

  const emit = (event: LiveEvent): void => {
    for (const listener of [...listeners]) listener(event)
  }
  const isHome = ({ of }: Following): boolean => of.series === home.series
  const allMarkets = (): MarketSpec[] =>
    [...following.values()].flatMap(({ markets }) => markets)
  /** The hub that lists a contract. The question is never answered from the ticker's name: a hub knows what it lists. */
  const listing = (ticker: string): Following | null => {
    for (const one of following.values())
      if (one.tickers.has(ticker)) return one
    return null
  }
  /** The hub that delivers the contracts of a series. */
  const followingOf = (series: string): Following | null => {
    const of = hubOf(series)
    if (of) return following.get(of.series) ?? null
    for (const one of following.values())
      if (one.markets.some(({ seriesTicker }) => seriesTicker === series))
        return one
    return null
  }

  /** What the engine of the series hears, and `onIndex`. */
  function take(one: Following, event: LiveEvent): void {
    // An engine trades on what it hears. A stand-in that nobody checked is not for trading.
    if (!isStandIn(event) || one.of.coin.estimateChecked) {
      one.engine.push(event)
      if (event.type === "index") options.onIndex?.(event)
    }
    note(one, event)
  }

  /** What the desk itself has to know of an event. */
  function note(one: Following, event: LiveEvent): void {
    if (event.type === "markets") {
      one.markets = event.markets
      one.tickers = new Set(event.markets.map(({ ticker }) => ticker))
    } else if (event.type === "health") {
      one.feeds = event.feeds
      options.onHealth?.(one.of.series, event.feeds)
    } else if (
      event.type === "index" &&
      event.tick.source === "official" &&
      // The engine drops a reading of another coin, so it does not count here either.
      (event.coin ?? BITCOIN.id) === one.of.coin.id
    )
      one.officialTs = confirmedTs(event.tick)
  }

  /** What one hub knows, without what the desk says once for all of them: the greeting and the list of contracts. */
  const stateOf = (one: Following): LiveEvent[] =>
    one.hub
      .snapshot()
      .filter(
        ({ type }) =>
          type === "quotes" ||
          type === "book" ||
          type === "prints" ||
          (isHome(one) && (type === "index" || type === "health"))
      )

  function pass(one: Following, event: LiveEvent): void {
    switch (event.type) {
      case "markets":
        return emit({ type: "markets", markets: allMarkets() })
      case "hello": {
        emit(event)
        // A listener has forgotten everything now. The hub that greets says its own part next.
        const markets = allMarkets()
        if (markets.length > 0) emit({ type: "markets", markets })
        for (const other of following.values())
          if (other !== one) stateOf(other).forEach(emit)
        return
      }
      case "index":
      case "health":
      case "bye":
        if (isHome(one)) emit(event)
        return
      case "quotes":
      case "book":
      case "prints":
        return emit(event)
    }
  }

  function open(of: UpDownSeries): void {
    const hub = options.openHub(of)
    const one: Following = {
      of,
      hub,
      engine: createEngine({
        ...shared,
        coin: of.coin.id,
        tradingHours: of.coin.tradingHours,
        closes: [],
      }),
      markets: [],
      tickers: new Set(),
      feeds: null,
      officialTs: null,
      leave: () => undefined,
    }
    for (const event of hub.snapshot()) take(one, event)
    one.leave = hub.on((event) => {
      take(one, event)
      pass(one, event)
    })
    following.set(of.series, one)
    if (isStarted) hub.start()
  }

  function close(one: Following): void {
    one.leave()
    one.hub.stop()
    following.delete(one.of.series)
  }

  function problemOf(one: Following, now: number): string | null {
    const { coin } = one.of
    if (coin.estimateChecked) return null
    const isAsked = coin.source !== "cfbenchmarks"
    const silence = isAsked ? RATE_SILENCE : INDEX_SILENCE
    // A time that is far ahead of our clock says as little as an old one: the clock was set back.
    const hasIndex =
      one.officialTs !== null && Math.abs(now - one.officialTs) < silence
    if (hasIndex) return null
    if (isAsked)
      return `There is no new price of ${coin.name}. The bot opens nothing on ${coin.name}'s contracts until one arrives.`
    const said = one.feeds?.find(({ id }) => id === "index")?.note
    const why = said ?? `${coin.name}'s official index has not arrived yet.`
    return `${why} The bot opens nothing on ${coin.name}'s contracts until the index arrives.`
  }

  open(home)

  return {
    start() {
      isStarted = true
      for (const { hub } of following.values()) hub.start()
    },
    stop() {
      listeners.clear()
      for (const one of [...following.values()]) close(one)
    },
    follow(series) {
      const wanted = new Map([[home.series, home]])
      const unknown: string[] = []
      for (const name of series) {
        const of = hubOf(name)
        if (of) wanted.set(of.series, of)
        else unknown.push(name)
      }
      const gone = [...following.values()].filter(
        ({ of }) => !wanted.has(of.series)
      )
      gone.forEach(close)
      for (const of of wanted.values()) if (!following.has(of.series)) open(of)
      // A hub that is new lists its contracts itself, as soon as it has read them.
      if (gone.length > 0) emit({ type: "markets", markets: allMarkets() })
      return unknown
    },
    followed: () => Array.from(following.values(), ({ of }) => of),
    hear(event) {
      for (const one of following.values()) {
        if (one.of.coin.id !== event.coin) continue
        one.engine.push(event)
        note(one, event)
      }
      options.onIndex?.(event)
    },
    on(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot() {
      const all = [...following.values()]
      const hello = all.flatMap((one) =>
        isHome(one) ? one.hub.snapshot().slice(0, 1) : []
      )
      const markets = allMarkets()
      return [
        ...hello,
        ...(markets.length > 0 ? [{ type: "markets", markets } as const] : []),
        ...all.flatMap(stateOf),
      ]
    },
    update(change) {
      shared = { ...shared, ...change }
      for (const { engine } of following.values()) engine.update(change)
    },
    addCloses(series, closes) {
      followingOf(series)?.engine.update({ closes })
    },
    // Whatever the engine is asked goes on to it whole: TypeScript says nothing about an argument that gets lost here.
    view(...asked) {
      const [ticker, now] = asked
      const one = listing(ticker)
      return one && problemOf(one, now) === null
        ? one.engine.view(...asked)
        : null
    },
    viewDespiteProblem: (...asked) =>
      listing(asked[0])?.engine.view(...asked) ?? null,
    book: (ticker) => listing(ticker)?.hub.book?.(ticker) ?? null,
    features: (ticker, now) =>
      listing(ticker)?.engine.features(ticker, now) ?? null,
    problem(series, now) {
      const one = followingOf(series)
      return one
        ? problemOf(one, now)
        : `The contracts of ${series} are not followed, so the bot opens nothing on them.`
    },
    problems: (now) =>
      Array.from(following.values()).flatMap((one) => {
        const problem = problemOf(one, now)
        return problem === null ? [] : [{ series: one.of.series, problem }]
      }),
  }
}
