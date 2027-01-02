/**
 * The declared list: for which contracts the rules prove that they are on one number, and how
 * sure that is. Each entry was made by reading the sentence of the contract, the text below it
 * and the contract terms that Kalshi files (`terms`, https://assets.kalshi.com/contract_terms/).
 *
 * To add one: `pnpm --filter gap-scan survey` lists what is not declared by its volume. Read the
 * terms for five things: the source, the moment, the average or rounding, what "above" says at
 * the strike itself, and what happens without a number. Any "fair price" makes it nearly sure.
 * Change an entry only together with its `version`: every gap in the record names it.
 *
 * All of them share one doubt that no rule takes away: before it pays, Kalshi may review any
 * outcome (rule 6.3 or 7.1 of its rulebook). Two contracts on one number would be reviewed alike.
 */
import type { NumberRules } from "@ktrader/core/gap-scan/payout"

export interface Family extends Pick<NumberRules, "noData"> {
  id: string
  version: number
  series: readonly string[]
  /** The files of the contract terms that were read. A series whose terms changed since is not confirmed. */
  terms: readonly string[]
  /** What the sentence says around `{strike}`, or around `{who}` for the winner of something. */
  says: RegExp
  /**
   * The step that the rules round the number to. `as_listed`: they name none, and the strikes of
   * its ranges show it (59,799.99 and then 59,800). What needs it is nearly sure.
   */
  step: NumberRules["step"] | "as_listed"
  /** Why two contracts of one event can be settled on two numbers. Null when the rules rule it out. */
  doubtInside: string | null
  /** The same for contracts of two events with the same sentence. */
  doubtAcross: string | null
  /** For the winner of something: whether one of those in the sentence has to win. Left out for a level. */
  winner?: { mustBeOne: boolean }
}

const CENTS = { size: 0.01, isInRules: true }
const WHOLE = { size: 1, isInRules: true }

/** Pays a price of Kalshi's own choice when a game is called off, for each contract by itself. */
const CALLED_OFF =
  "If the game is called off or does not start within two days, Kalshi pays each contract a fair price of its own."
const DID_NOT_PLAY =
  "If the player does not play or the game is called off, Kalshi pays each contract a fair price of its own."
const NO_WEATHER =
  "Without a report Kalshi pays each contract the last fair price."
const UNSAID =
  "The terms do not say what is paid when the number is not published."

const CRYPTO_AVERAGE =
  /^If the simple average of the sixty seconds of CF Benchmarks' .+ before .+ is \{strike\} at .+, then the market resolves to Yes\.$/

const game = { noData: "a_price", step: WHOLE } as const

export const FAMILIES: readonly Family[] = [
  {
    id: "crypto-average",
    version: 1,
    // Not Bitcoin's or anybody's 15 minutes: those have one strike each.
    series: [
      "KXBTCD",
      "KXBTC",
      "KXETHD",
      "KXETH",
      "KXSOLD",
      "KXSOLE",
      "KXXRPD",
      "KXXRP",
      "KXBNBD",
      "KXBNB",
      "KXHYPED",
      "KXHYPE",
    ],
    terms: ["BTC", "ETH", "CRYPTO"],
    says: CRYPTO_AVERAGE,
    // "If no data is available … then affected strikes resolve to No."
    noData: "all_no",
    step: "as_listed",
    doubtInside: null,
    doubtAcross: null,
  },
  {
    // The same average in words and terms of its own.
    id: "doge-average",
    version: 1,
    series: ["KXDOGED", "KXDOGE"],
    terms: ["DOGE"],
    says: /^If there is a 60 second average of CF Benchmarks' Dogecoin .+ before .+ is \{strike\} at .+, then/,
    // "… then the market resolves based upon the nearest Underlying available prior to <time>".
    noData: "another_number",
    step: "as_listed",
    doubtInside: null,
    doubtAcross: null,
  },
  {
    id: "pump-price",
    version: 1,
    series: ["KXAAAGASD", "KXAAAGASW", "KXAAAGASM"],
    terms: ["AAAGAS"],
    says: /^If average regular gas prices for United States are \{strike\} on .+ according to AAA, then/,
    // "the last available day's data"
    noData: "another_number",
    step: null,
    doubtInside: null,
    doubtAcross:
      "The day and the week read the same page at two moments, so they can be settled on two prices.",
  },
  {
    id: "diesel-price",
    version: 1,
    series: ["KXDIESELD", "KXDIESELW", "KXDIESELMON"],
    terms: ["ECONSTAT"],
    says: /^If the Diesel Price on .+ is \{strike\}, then/,
    noData: "a_price",
    step: null,
    doubtInside: UNSAID,
    doubtAcross: UNSAID,
  },
  {
    id: "commodity-close",
    version: 1,
    series: [
      "KXWTI",
      "KXWTIW",
      "KXGOLDD",
      "KXGOLDW",
      "KXGOLDMON",
      "KXSILVERD",
      "KXSILVERW",
      "KXSILVERMON",
      "KXBRENTD",
      "KXBRENTW",
      "KXBRENTMON",
      "KXNATGASD",
      "KXNATGASW",
      "KXNATGASMON",
      "KXCOPPERD",
      "KXCOPPERW",
      "KXCOPPERMON",
    ],
    terms: ["COMMODITIES"],
    says: /^If the (?:daily settlement price|close price of the 1-minute candlestick) for .+ on .+ is \{strike\}.*, then/,
    // "the most recently available published data will be used"
    noData: "another_number",
    // "The settlement value is rounded to the nearest 2 decimal places."
    step: CENTS,
    doubtInside: null,
    doubtAcross: null,
  },
  {
    id: "stock-index-close",
    version: 1,
    series: ["KXINX", "KXINXU", "KXNASDAQ100", "KXNASDAQ100U"],
    terms: ["INX", "NASDAQ100"],
    says: /^If the .*(?:S&P 500|Nasdaq.?100).* on .+ is \{strike\}.*, then/i,
    // "the Expiration Value will be the value most recently available prior"
    noData: "another_number",
    step: { size: 0.01, isInRules: false },
    doubtInside: null,
    doubtAcross:
      "Kalshi does not always settle the ranges and the levels of the same day on one value.",
  },
  {
    id: "consumer-prices",
    version: 1,
    series: ["KXCPI", "KXCPIYOY"],
    terms: ["CPI", "YOYCPI"],
    says: /^If the Consumer Price Index \(CPI\) increases by \{strike\}% in .+, then/,
    // "the Expiration Value will be calculated by …"
    noData: "another_number",
    step: { size: 0.1, isInRules: true },
    doubtInside: null,
    doubtAcross: null,
  },
  {
    id: "jobs-and-growth",
    version: 1,
    series: ["KXU3", "KXPAYROLLS", "KXGDP"],
    terms: ["U3", "PAYROLLS", "GDP"],
    says: /^If (?:the seasonally adjusted unemployment rate|the increase in total non-farm payroll employment|real GDP) .*\{strike\}.*, then/,
    // The month or the quarter before takes its place.
    noData: "another_number",
    step: null,
    doubtInside: null,
    doubtAcross: null,
  },
  {
    id: "fed-rate",
    version: 1,
    series: ["KXFED"],
    terms: ["FED"],
    says: /^If the upper bound of the target federal funds rate .+ is \{strike\}% following .+, then/,
    noData: "all_no",
    step: null,
    doubtInside: null,
    doubtAcross: null,
  },
  {
    id: "fed-decision",
    version: 1,
    series: ["KXFEDDECISION"],
    terms: ["FEDDECISION"],
    says: /^If the Federal Reserve does a \{who\} on .+, then/,
    // "Only one bucket, at maximum, can resolve to Yes." A meeting that is called off counts as no change.
    noData: "another_number",
    step: WHOLE,
    doubtInside: null,
    doubtAcross: null,
    // A step of less than 25 points has no contract of its own.
    winner: { mustBeOne: false },
  },
  {
    id: "exchange-rate",
    version: 1,
    series: ["KXEURUSD", "KXGBPUSD", "KXUSDJPY"],
    terms: ["EURUSD", "GBPUSD", "USDJPY"],
    says: /^If the open price of the .+ for .+ is \{strike\} at .+, then/,
    noData: "all_no",
    step: null,
    doubtInside: null,
    doubtAcross: null,
  },
  {
    id: "film-score",
    version: 1,
    series: ["KXRT"],
    terms: ["RT"],
    says: /^If .+ has a Tomatometer score of \{strike\} on .+, then/,
    noData: "all_no",
    step: null,
    doubtInside: null,
    doubtAcross: null,
  },
  {
    id: "daily-temperature",
    version: 1,
    series: ["NY", "CHI", "MIA", "AUS", "DEN", "LAX", "PHIL"]
      .map((city) => `KXHIGH${city}`)
      .concat(
        "SFO SEA ATL PHX HOU DAL SATX MIN BOS DC LV NOLA OKC"
          .split(" ")
          .map((city) => `KXHIGHT${city}`),
        "NYC CHI MIA AUS DEN LAX PHIL SFO SEA ATL PHX HOU DAL SATX MIN BOS DC LV NOLA OKC"
          .split(" ")
          .map((city) => `KXLOWT${city}`)
      ),
    terms: ["GLOBALTEMPERATURE"],
    says: /^If the (?:maximum|minimum) temperature recorded at .+ for .+, is \{strike\}° fahrenheit according to The Weather Company, then/,
    noData: "a_price",
    // The report is in whole degrees. The rules do not say so.
    step: { size: 1, isInRules: false },
    doubtInside: NO_WEATHER,
    doubtAcross: NO_WEATHER,
  },
  {
    id: "game-points",
    version: 1,
    series: [
      "KXNBATOTAL",
      "KXNBA1HTOTAL",
      "KXNBA2HTOTAL",
      "KXNBA1QTOTAL",
      "KXNBA2QTOTAL",
      "KXNBA3QTOTAL",
      "KXNBA4QTOTAL",
      "KXNBATEAMTOTAL",
      "KXNFLTOTAL",
      "KXNFLTEAMTOTAL",
      "KXNCAAFTOTAL",
      "KXNCAAMBTOTAL",
      "KXNHLTOTAL",
      "KXEPLTOTAL",
    ],
    terms: [
      "BASKETBALLTOTALS",
      "FOOTBALLTOTALS",
      "FOOTBALLENTITYSTAT",
      "NHLTOTALS",
      "SOCCERTOTALS",
    ],
    says: /^If .*\{strike\} .*(?:points|goals).* (?:originally )?scheduled for .+, then/,
    ...game,
    doubtInside: CALLED_OFF,
    doubtAcross: CALLED_OFF,
  },
  {
    // Ahead at the end of a half or a quarter. The whole game is in `margin.ts`.
    id: "part-margin",
    version: 1,
    series: [
      "KXNBA1HSPREAD",
      "KXNBA2HSPREAD",
      "KXNBA1QSPREAD",
      "KXNBA2QSPREAD",
      "KXNBA3QSPREAD",
      "KXNBA4QSPREAD",
      "KXNFL1HSPREAD",
      "KXNFL2HSPREAD",
      "KXNCAAF1HSPREAD",
    ],
    terms: ["BASKETBALLSPREADS", "FOOTBALLSPREAD"],
    says: /^If .+ wins by \{strike\} points in the (?:1st|2nd|3rd|4th) .+ scheduled for .+, then/,
    ...game,
    doubtInside: CALLED_OFF,
    doubtAcross: CALLED_OFF,
  },
  {
    id: "player-count",
    version: 1,
    series: [
      "KXNBAPTS",
      "KXNBA3PT",
      "KXNBAREB",
      "KXNBAAST",
      "KXNBAPRA",
      "KXNBASTL",
      "KXNFLRECYDS",
      "KXNFLRSHYDS",
      "KXNFLPASSYDS",
      "KXNFLREC",
      "KXNFLTD",
    ],
    terms: ["NBAPLAYERSTAT", "FOOTBALLENTITYSTAT"],
    says: /^If .+ (?:records|scores) \{strike\} .+ originally scheduled for .+, then/,
    ...game,
    doubtInside: DID_NOT_PLAY,
    doubtAcross: DID_NOT_PLAY,
  },
  {
    id: "game-winner",
    version: 1,
    series: [
      "KXNBAGAME",
      "KXNFLGAME",
      "KXNCAAFGAME",
      "KXNCAAMBGAME",
      "KXNCAAWBGAME",
      "KXNHLGAME",
      "KXATPMATCH",
      "KXWTAMATCH",
      "KXATPCHALLENGERMATCH",
      "KXWTACHALLENGERMATCH",
      "KXITFMATCH",
      "KXITFWMATCH",
    ],
    terms: [
      "BASKETBALLGAMEWIN",
      "FOOTBALLGAMEWIN",
      "NHLWINNINGINPERIOD",
      "TENNISMATCHWINNER",
    ],
    says: /^If \{who\} wins the .+ vs .+, then/,
    ...game,
    doubtInside: CALLED_OFF,
    doubtAcross: CALLED_OFF,
    // A tie in football pays both half a dollar, which is a dollar together all the same.
    winner: { mustBeOne: true },
  },
]
