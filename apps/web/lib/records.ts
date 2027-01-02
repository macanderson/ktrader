import {
  type BookSide,
  type MarketKind,
  opposite,
  type PickLine,
  type Prediction,
  type Price,
  type ScoreLine,
  type Side,
  type SizeTier,
  type TradeWords,
} from "@ktrader/core"
import { PARTS } from "@ktrader/core/learning/trust"
import { MIN_DAYS, MIN_TRADES } from "@ktrader/core/sim/stats"
import type { Night, PartTrust } from "@ktrader/core/learning/trust"
import type { Micros } from "@ktrader/core/units"
import { coinOf, coinOfTicker, seriesOf } from "@ktrader/kalshi/coins"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { parseMarket } from "@ktrader/kalshi/tickers"
import {
  dayOfYear,
  hourOfDay,
  strike,
  timeOfDay,
  timeRange,
} from "@ktrader/ui/lib/format"
import { callWord, contractName } from "@ktrader/ui/lib/words"

const QUARTER_HOUR = 15 * 60_000

/** One size class over many finished markets. */
export interface TierRecord {
  tier: SizeTier
  orders: number
  /** Dollars spent on each side. */
  yes: Micros
  no: Micros
  /** What the class made after fees if everything was held to the result. */
  profit: Micros
  /** Price move in their favour after 60 seconds, in price units. */
  after60s: number | null
}

/** The line the others are measured against. */
export const isKalshi = ({ source }: Pick<ScoreLine, "source">): boolean =>
  source === "kalshi"

/**
 * A lower error is better, and a difference smaller than its margin proves
 * nothing. Results of one day share its luck, so one day has no margin at all.
 */
export function versusKalshi({
  versusMarket,
  margin,
  days,
}: Pick<ScoreLine, "versusMarket" | "margin" | "days">):
  "better" | "worse" | "unclear" | "early" {
  if (days < 2) return "early"
  if (versusMarket + margin < 0) return "better"
  return versusMarket - margin > 0 ? "worse" : "unclear"
}

const counted = (n: number, unit: string): string =>
  `${n.toLocaleString("en-US")} ${unit}${n === 1 ? "" : "s"}`

/** "49 contracts over 1 day". */
const contractsOver = ({
  contracts,
  days,
}: Pick<PickLine, "contracts" | "days">): string =>
  `${counted(contracts, "contract")} over ${counted(days, "day")}`

/** What the record of the picks allows to be said, in one or two sentences. */
export function pickWords({
  contracts,
  days,
  hasEnough,
  buying,
}: Pick<PickLine, "contracts" | "days" | "hasEnough" | "buying">): string {
  const bar = `It takes ${MIN_TRADES} over ${MIN_DAYS} days`
  if (!hasEnough)
    return `Too little to go on: ${contractsOver({ contracts, days })}. ${bar}.`
  const { made, margin } = buying
  if (!buying.hasEnough || made === null || margin === null)
    return `There is enough to say how often the picks were right, and too little to judge their prices: ${contractsOver({ contracts: buying.bought, days: buying.days })} could be bought. ${bar}.`
  if (made - margin > 0)
    return "Buying at the prices they named would have made money, by more than the margin of error."
  return made + margin < 0
    ? "Buying at the prices they named would have lost money, by more than the margin of error."
    : "Whether buying at the prices they named makes or loses money cannot be told yet: the average is within the margin of error."
}

/** A saved prediction knows its strikes and when the contract ended. */
export const predictedContract = (
  prediction: Pick<
    Prediction,
    "ticker" | "kind" | "closeTs" | "floorStrike" | "capStrike"
  >
): string =>
  contractName({
    ...prediction,
    title: "",
    label: prediction.ticker,
    openTs: prediction.closeTs - QUARTER_HOUR,
  })

/** What a ticker says, with its coin. Null for a series without a row: nobody knows what it is about, and it must not read as Bitcoin. */
const readTicker = (ticker: string) => {
  const [market, coin] = [parseMarket(ticker), coinOfTicker(ticker)]
  return market && coin && { ...market, coin }
}

/** "KXETHD-26DEC0915-T2999.99", or "KXINXU-26DEC09H1500-T6899.9999": Kalshi writes the hour of an index with an H. */
const LEVEL_TICKER =
  /-\d\d[A-Z]{3}\d\dH?([01]\d|2[0-3])(?:00)?-T(\d+(?:\.\d+)?)$/

/**
 * A level of something that is no coin. No dollar sign: an index has points, and a currency is a
 * rate. The strike lies a hair below the level it means, in whatever decimals it is written:
 * 6,899.9999, or 1.16999 of a currency.
 */
function plainLevel(level: string): string {
  const places = level.split(".")[1]?.length ?? 0
  const steps = Math.round(Number(level) * 10 ** places)
  const isHairBelow = places > 0 && steps % 100 === 99
  const value = (isHairBelow ? steps + 1 : steps) / 10 ** places
  return value.toLocaleString("en-US", { maximumFractionDigits: places })
}

/** "3 PM above 6,900", or "3 PM above $3,000" for a coin, for whoever follows a market that `parseMarket` does not read. */
function levelMoment(ticker: string): string | null {
  const [, hour, level] = LEVEL_TICKER.exec(ticker) ?? []
  if (hour === undefined || level === undefined) return null
  const coin = coinOf(factsOf(ticker).asset.id)
  const words = coin ? strike(Number(level), coin.decimals) : plainLevel(level)
  const clock = Number(hour)
  return `${((clock + 11) % 12) + 1} ${clock < 12 ? "AM" : "PM"} above ${words}`
}

/** Which contract of its type a ticker is: "3:45 – 4:00 PM", "4 PM above $50,300". For a list of one type alone. */
export function tickerMoment(ticker: string): string {
  const market = parseMarket(ticker)
  if (!market)
    return factsOf(seriesOf(ticker)).kind.id.startsWith("above")
      ? (levelMoment(ticker) ?? ticker)
      : ticker
  const { closeTs, strike: named } = market
  // A ticker says no more than its coin, so a level has the decimals that the coin settles on.
  const level = (value: number): string =>
    strike(value, coinOfTicker(ticker)?.decimals)
  switch (named.kind) {
    case "updown":
      return timeRange(closeTs - QUARTER_HOUR, closeTs)
    case "above":
      return `${hourOfDay(closeTs)} above ${level(named.floor)}`
    case "range":
      return `${hourOfDay(closeTs)} around ${level(named.middle)}`
    case "tail":
      return `${hourOfDay(closeTs)} ${named.end === "lower" ? "below" : "above"} ${level(named.edge)}`
  }
}

/**
 * A contract's name when only its ticker is known, as in the bot's records: "Bitcoin,
 * 3:45 – 4:00 PM". What it is about comes first, because the bots trade many markets.
 */
export function tickerName(ticker: string): string {
  const { asset, series } = factsOf(seriesOf(ticker))
  // A series that is in no list has only its ticker for a name.
  return asset.id === series ? ticker : `${asset.name}, ${tickerMoment(ticker)}`
}

/** The price that an hourly level asks about: "$50,300". Null for any other contract. */
export function levelOf(ticker: string): string | null {
  const market = readTicker(ticker)
  return market?.strike.kind === "above"
    ? strike(market.strike.floor, market.coin.decimals)
    : null
}

/** What a contract is a bet on, when only its ticker is known. */
export function kindOf(ticker: string): MarketKind {
  const kind = readTicker(ticker)?.strike.kind
  return kind === undefined || kind === "tail" ? "other" : kind
}

/** A side of a contract, as its owner says it: "UP" and "DOWN" in a 15-minute window, "YES" and "NO" elsewhere. */
export const sideOn = (ticker: string, side: Side): string =>
  callWord(kindOf(ticker), side)

/**
 * An order is a bid for YES or an offer of YES. What that means to its owner
 * depends on whether it closes a position they hold.
 */
export function tradeWords(
  book: BookSide,
  price: Price,
  closes: boolean
): TradeWords {
  const yes = (book === "bid") !== closes
  return {
    verb: closes ? "Sell" : "Buy",
    side: yes ? "yes" : "no",
    price: yes ? price : opposite(price),
  }
}

/** What the readers hold back for now: see `@ktrader/live/jobs/seal`. */
export interface HeldBack {
  /** From this moment on nothing is held back. Epoch ms, a midnight in UTC. */
  until: number
  /** By series: contracts that close after this moment are left out. */
  from: Readonly<Record<string, number>>
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]

/**
 * "Dec 6, 2026", the day in UTC. The sealed weeks begin and end at midnight
 * UTC, which is the evening before in New York.
 */
export function utcDate(ts: number): string {
  const date = new Date(ts)
  return `${MONTHS[date.getUTCMonth()] ?? ""} ${date.getUTCDate()}, ${date.getUTCFullYear()}`
}

/** What people call the contracts of a series. Its ticker when it has no name here. */
const SERIES_WORDS: Record<string, string> = {
  KXBTC15M: "15-minute windows",
  KXBTCD: "hourly contracts",
  KXBTC: "hourly contracts",
}

/**
 * Which days are held back, and until when: "15-minute windows from Dec 6,
 * 2026", "Jan 17, 2027".
 */
export function heldBackWords({ until, from }: HeldBack): {
  what: string
  until: string
} {
  const parts = [
    ...new Set(
      Object.entries(from)
        .sort(([, a], [, b]) => a - b)
        .map(
          ([series, since]) =>
            `${SERIES_WORDS[series] ?? series} from ${utcDate(since)}`
        )
    ),
  ]
  const last = parts.pop() ?? ""
  return {
    what: parts.length > 0 ? `${parts.join(", ")} and ${last}` : last,
    until: utcDate(until),
  }
}

/** A day and a time in New York: "Dec 28, 12:15 PM". */
export const dayAndTime = (ts: number): string =>
  `${dayOfYear(ts)}, ${timeOfDay(ts)}`

/**
 * What the nightly learner follows, in the words of the pages. A 15-minute
 * window always lasts as long. Hourly contracts trade for an hour or for days,
 * so their parts can only be named as shares of that time.
 */
export const WEIGHT_SERIES: Record<
  string,
  { title: string; minutes: number | null }
> = {
  KXBTC15M: { title: "15-minute windows", minutes: 15 },
  KXBTCD: { title: "Hourly levels", minutes: null },
}

const PART_NAMES = ["Start", "Early", "Middle", "Late", "Near the end"]
/** A contract is looked at this many times, evenly spread over its life. */
const LOOKS = 15

/** One part of a contract's life over the nights: where it stands, and how it got there. */
export interface WeightLine {
  /** "Early". */
  part: string
  /** When that is: "Minutes 4 to 6", or "27% to 40% of its time". */
  when: string
  /** The newest night's trust. Null while our odds are not used at all. */
  now: PartTrust | null
  /** The share night by night, oldest first. Nights without any trust are left out. */
  history: { ts: number; share: number }[]
}

/**
 * The nights of one series as one line for each part of a contract's life that
 * is learned separately. `minutes` is how long such a contract lasts, when that
 * is always the same.
 */
export function weightLines(
  nights: readonly Night[],
  minutes: number | null
): WeightLine[] {
  const newest = nights.at(-1)
  const share = (look: number) => `${Math.round((look / LOOKS) * 100)}%`
  return PARTS.map(([first, last], i) => ({
    part: PART_NAMES[i] ?? `Part ${i + 1}`,
    when:
      minutes === null
        ? `${share(first)} to ${share(last)} of its time`
        : `Minutes ${(first * minutes) / LOOKS} to ${(last * minutes) / LOOKS}`,
    now: newest?.trust[i] ?? null,
    history: nights.flatMap(({ ts, trust }) => {
      const at = trust[i]
      return at ? [{ ts, share: at.share }] : []
    }),
  }))
}
