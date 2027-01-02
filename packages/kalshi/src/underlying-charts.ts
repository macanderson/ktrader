/**
 * Where Kalshi draws the price of every underlying that is not a coin: currencies, stock
 * indices, yields, metals and oil. Safe in the browser. Data and nothing else:
 * `underlying-events.ts` works out from it which events hold a day of values.
 *
 * A row is a price to save and nothing more. It gives no underlying odds, contracts or
 * orders: that takes a row of `COINS` in `series-rows.ts`, which then takes its trading
 * hours from here. What the pages call some of them is a row of `ASSETS` there.
 *
 * Kalshi draws the chart of an event for every ticker of the right form, also where it
 * listed no contract, as at night in its weekly maintenance. So a row needs the form of
 * its tickers and no list of events. All of it was read from
 * `GET /live_data/events/<event>` and `GET /series/<series>`.
 */
import type { Stretch, Timetable } from "@ktrader/core/trading-hours"

import type { Coin } from "./series-rows"

/** The hours of a price, and how far somebody looked up its holidays. */
export interface PriceCalendar extends Timetable {
  /**
   * The last day in New York up to which `days` has every holiday and early close of
   * `documents`. Null: the price has none. `calendarProblem` says when it ends too soon.
   */
  through: string | null
  /** Where the holidays stand, for whoever adds the next ones. */
  documents: readonly string[]
}

/** The events whose charts draw one value a minute. */
export interface MinuteCharts {
  /**
   * How a ticker says when its event closes in New York: `{yy}` `{MON}` `{dd}` `{HH}`
   * `{mm}` are 26, DEC, 30, 16 and 05.
   */
  ticker: string
  /** When they close, in minutes from midnight in New York. On a day that ends earlier they close with it. */
  closes: readonly number[]
  /** How much time before its close one chart covers. */
  spanMs: number
  /** Only the last trading day of a week has one. */
  isWeekly?: true
}

export interface UnderlyingChart extends Pick<Coin, "name" | "source"> {
  /**
   * As Kalshi writes it in its charts (`details.asset`): "GOLD", "USDJPY". `Asset.id` is
   * another name for two of them: INX is SPX there, and NDQ is NDX.
   */
  id: string
  /**
   * When the price is made. In other hours a chart repeats the last price or shows one
   * that no contract settles on. A holiday that is missing here is read like any day,
   * and a chart that repeats itself is then saved as if it were the market.
   */
  tradingHours: PriceCalendar
  /**
   * Its 15-minute series: each chart draws one value a second for the hour up to the close,
   * also where no contract is listed in the series. Null: Kalshi answers 404 for its tickers.
   */
  seconds: string | null
  /**
   * The charts of seconds show the hour before the request, whatever event is asked for. So
   * the last part before the close can be read for almost an hour after it, and a second
   * that nobody asked for within an hour is gone.
   */
  isLiveOnly?: true
  minutes: MinuteCharts
  /** For how long after the market closes its closing value is still worked out. Contracts on the close settle on it. */
  closingMs?: number
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Minutes from midnight. */
const FIVE_PM = 1_020
const SIX_PM = 1_080
const MIDNIGHT = 1_440

const NONE: readonly Stretch[] = []
const ALL_DAY: readonly Stretch[] = [[0, MIDNIGHT]]
const UNTIL_FIVE: readonly Stretch[] = [[0, FIVE_PM]]
const WITH_BREAK: readonly Stretch[] = [
  [0, FIVE_PM],
  [SIX_PM, MIDNIGHT],
]

/**
 * The schedule of every price of Pyth, in the field `schedule`. `settlement_sources` of a
 * series at Kalshi names its price there. A day of it has no year and it reaches about half
 * a year ahead, so it confirms the calendar of an exchange and seldom replaces it.
 */
const PYTH = "https://history.pyth-lazer.dourolabs.app/history/v1/symbols"

const weekOf = (
  sunday: readonly Stretch[],
  toThursday: readonly Stretch[],
  friday: readonly Stretch[]
): Timetable["week"] => [
  sunday,
  toThursday,
  toThursday,
  toThursday,
  toThursday,
  friday,
  NONE,
]

/** New Year, when currencies and metals close at 5 PM on the eve. */
const NEW_YEAR: Timetable["days"] = {
  "2026-12-31": UNTIL_FIVE,
  "2027-01-01": NONE,
}
/** With Christmas, which most of them keep the same way. */
const YEAR_END: Timetable["days"] = {
  "2026-12-24": UNTIL_FIVE,
  "2026-12-25": NONE,
  ...NEW_YEAR,
}

/**
 * The currencies of Pyth that follow New York close on these days alone. In 2027 Christmas
 * is a Saturday and both eves are Fridays, so that year adds no day.
 */
const CURRENCY_DAYS: Omit<PriceCalendar, "week"> = {
  days: YEAR_END,
  through: "2027-12-31",
  documents: [PYTH],
}

/** Currencies: from Sunday 5 PM to Friday 5 PM without a stop. The currency rows of `series-rows.ts` take it too. */
export const CURRENCIES: PriceCalendar = {
  week: weekOf([[FIVE_PM, MIDNIGHT]], ALL_DAY, UNTIL_FIVE),
  ...CURRENCY_DAYS,
}

/** Currencies whose price also stops from 5 to 6 PM. */
const CURRENCIES_WITH_BREAK: PriceCalendar = {
  week: weekOf([[SIX_PM, MIDNIGHT]], WITH_BREAK, UNTIL_FIVE),
  ...CURRENCY_DAYS,
}

/** The Thai baht is made on Christmas as on any other day: `FX.USD/THB` closes for New Year alone. */
const THAILAND: PriceCalendar = { ...CURRENCIES, days: NEW_YEAR }

/** So is the Turkish lira, `FX.USD/TRY`. */
const TURKEY: PriceCalendar = { ...CURRENCIES_WITH_BREAK, days: NEW_YEAR }

/** The Brazilian real: 8 AM to 5 PM. On both eves the charts stood still all day. */
const BRAZIL: PriceCalendar = {
  week: weekOf(NONE, [[480, FIVE_PM]], [[480, FIVE_PM]]),
  days: {
    "2026-12-24": NONE,
    "2026-12-25": NONE,
    "2026-12-31": NONE,
    "2027-01-01": NONE,
    "2027-02-08": NONE,
    "2027-02-09": NONE,
    // Ash Wednesday, from 1 PM in São Paulo.
    "2027-02-10": [[660, FIVE_PM]],
    "2027-03-26": NONE,
    "2027-04-21": NONE,
    "2027-05-27": NONE,
    "2027-09-07": NONE,
    "2027-10-12": NONE,
    "2027-11-02": NONE,
    "2027-11-15": NONE,
    "2027-12-24": NONE,
    "2027-12-31": NONE,
  },
  through: "2027-12-31",
  documents: [
    "B3, Ofício Circular 057/2026-VNC, https://www.b3.com.br (Calendário de feriados em 2027)",
    PYTH,
  ],
}

/** A day in Shanghai is the evening before it and the morning of it here. */
const SHANGHAI_EVENING: Stretch = [1_230, MIDNIGHT]
const SHANGHAI_MORNING: Stretch = [0, 690]

/**
 * What is left of the days here when Shanghai has these holidays. An evening belongs to the
 * next day there, and no eve of a holiday ends early. The working Saturdays and Sundays
 * that make up for a holiday bring no price: Pyth lists none.
 */
function closedInShanghai(holidays: readonly string[]): Timetable["days"] {
  const after = (day: string, days: number): string =>
    new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10)
  const trades = (day: string): boolean =>
    new Date(day).getUTCDay() % 6 !== 0 && !holidays.includes(day)
  return Object.fromEntries(
    holidays
      .flatMap((holiday) => [after(holiday, -1), holiday])
      .map((day) => [
        day,
        [
          ...(trades(day) ? [SHANGHAI_MORNING] : []),
          ...(trades(after(day, 1)) ? [SHANGHAI_EVENING] : []),
        ],
      ])
  )
}

/**
 * The yuan on the mainland: Shanghai's hours, which are an hour later here in summer. This
 * holds both. Christmas is a working day there.
 */
const SHANGHAI: PriceCalendar = {
  week: weekOf(
    [SHANGHAI_EVENING],
    [SHANGHAI_MORNING, SHANGHAI_EVENING],
    [SHANGHAI_MORNING]
  ),
  days: closedInShanghai([
    "2027-01-01",
    "2027-02-05",
    "2027-02-08",
    "2027-02-09",
    "2027-02-10",
    "2027-02-11",
    "2027-02-12",
    "2027-04-05",
    "2027-05-03",
    "2027-05-04",
    "2027-05-05",
    "2027-06-09",
    "2027-09-15",
    "2027-10-01",
    "2027-10-04",
    "2027-10-05",
    "2027-10-06",
    "2027-10-07",
  ]),
  through: "2027-12-31",
  documents: [
    "China Foreign Exchange Trade System, holidays of the currencies of the interbank foreign exchange market, row CNY (notice 315 of 2026), https://www.chinamoney.com.cn/chinese/mgwhjjr/",
    PYTH,
  ],
}

/** A US holiday on which COMEX stops at 2:30 PM and opens again in the evening. */
const METALS_HOLIDAY: readonly Stretch[] = [
  [0, 870],
  [SIX_PM, MIDNIGHT],
]

/**
 * COMEX. It settles the hours of a holiday about two weeks before, and Pyth's schedule of
 * platinum (`Metal.XPT/USD`) ends with July: what comes from Labor Day on is not known yet.
 */
const METALS: PriceCalendar = {
  week: weekOf([[SIX_PM, MIDNIGHT]], WITH_BREAK, UNTIL_FIVE),
  days: {
    ...YEAR_END,
    "2026-11-26": METALS_HOLIDAY,
    "2026-12-24": [[0, 825]],
    "2027-01-18": METALS_HOLIDAY,
    "2027-02-15": METALS_HOLIDAY,
    "2027-03-25": UNTIL_FIVE,
    "2027-03-26": NONE,
    "2027-05-31": METALS_HOLIDAY,
    "2027-06-18": [[0, 780]],
    "2027-07-05": METALS_HOLIDAY,
  },
  through: "2027-09-05",
  documents: [
    PYTH,
    "CME Group, https://www.cmegroup.com/tools-information/holiday-calendar.html",
  ],
}

/** Oil and US gas. Kalshi also lists them on Friday evenings and at Christmas, and Pyth makes their prices around the clock. */
const ENERGY: PriceCalendar = {
  week: weekOf([[SIX_PM, MIDNIGHT]], WITH_BREAK, WITH_BREAK),
  days: {},
  through: null,
  documents: [PYTH],
}

const GAS_EVENING: Stretch = [1_190, MIDNIGHT]
/** A US holiday: it stops at 1:30 PM and opens again in the evening. */
const GAS_HOLIDAY: readonly Stretch[] = [[0, 809], GAS_EVENING]
/** Dutch gas: from 7:50 PM to 5 PM. Its contracts close a minute before the hour. */
const DUTCH_GAS: PriceCalendar = {
  week: weekOf(
    [GAS_EVENING],
    [[0, FIVE_PM - 1], GAS_EVENING],
    [[0, FIVE_PM - 1]]
  ),
  days: {
    "2026-12-24": [[0, 839]],
    "2026-12-25": NONE,
    "2026-12-31": [[0, 899]],
    "2027-01-01": NONE,
    // Good Friday to Easter Monday. The evening before belongs to the closed day.
    "2027-03-25": [[0, FIVE_PM - 1]],
    "2027-03-26": NONE,
    "2027-03-28": NONE,
    "2027-03-29": [GAS_EVENING],
    "2027-05-31": GAS_HOLIDAY,
    "2027-06-18": [[0, 809]],
    "2027-07-05": GAS_HOLIDAY,
    "2027-09-06": GAS_HOLIDAY,
    "2027-11-25": GAS_HOLIDAY,
    "2027-11-26": [[0, 899]],
    "2027-12-24": [[0, 839]],
    "2027-12-31": [[0, 899]],
  },
  through: "2027-12-31",
  documents: [
    "ICE Endex, https://www.ice.com/publicdocs/ICE_Endex_Trading_Schedule.pdf",
    PYTH,
  ],
}

/** Stocks: 9:30 AM to 4 PM. The holidays are those of the New York Stock Exchange. */
const STOCKS_DAY: readonly Stretch[] = [[570, 960]]
const STOCKS_SHORT: readonly Stretch[] = [[570, 780]]
const STOCKS: PriceCalendar = {
  week: weekOf(NONE, STOCKS_DAY, STOCKS_DAY),
  days: {
    "2026-09-07": NONE,
    "2026-11-26": NONE,
    "2026-11-27": STOCKS_SHORT,
    "2026-12-24": STOCKS_SHORT,
    "2026-12-25": NONE,
    "2027-01-01": NONE,
    "2027-01-18": NONE,
    "2027-02-15": NONE,
    "2027-03-26": NONE,
    "2027-05-31": NONE,
    "2027-06-18": NONE,
    "2027-07-05": NONE,
    "2027-09-06": NONE,
    "2027-11-25": NONE,
    "2027-11-26": STOCKS_SHORT,
    "2027-12-24": NONE,
  },
  through: "2027-12-31",
  documents: ["NYSE, https://www.nyse.com/markets/hours-calendars"],
}

/**
 * US yields: 2:30 AM to 5 PM. The holidays and the early closes at 2 PM are those of the US
 * bond market: on them the charts stood still. On a holiday in London alone they begin at 8 AM,
 * also on the days that London takes off in place of a Christmas at the weekend.
 */
const YIELDS_DAY: readonly Stretch[] = [[150, FIVE_PM]]
const YIELDS_SHORT: readonly Stretch[] = [[150, 840]]
const YIELDS_LATE: readonly Stretch[] = [[480, FIVE_PM]]
const YIELDS: PriceCalendar = {
  week: weekOf(NONE, YIELDS_DAY, YIELDS_DAY),
  days: {
    "2026-10-12": NONE,
    "2026-11-11": NONE,
    "2026-11-26": NONE,
    "2026-11-27": YIELDS_SHORT,
    "2026-12-24": YIELDS_SHORT,
    "2026-12-25": NONE,
    "2026-12-28": YIELDS_LATE,
    "2026-12-31": YIELDS_SHORT,
    "2027-01-01": NONE,
    "2027-01-18": NONE,
    "2027-02-15": NONE,
    "2027-03-25": YIELDS_SHORT,
    "2027-03-26": NONE,
    "2027-03-29": YIELDS_LATE,
    "2027-05-03": YIELDS_LATE,
    "2027-05-28": YIELDS_SHORT,
    "2027-05-31": NONE,
    "2027-06-18": NONE,
    "2027-07-02": YIELDS_SHORT,
    "2027-07-05": NONE,
    "2027-08-30": YIELDS_LATE,
    "2027-09-06": NONE,
    "2027-10-11": NONE,
    "2027-11-11": NONE,
    "2027-11-25": NONE,
    "2027-11-26": YIELDS_SHORT,
    "2027-12-23": YIELDS_SHORT,
    "2027-12-24": NONE,
    "2027-12-27": YIELDS_LATE,
    "2027-12-28": YIELDS_LATE,
    "2027-12-31": YIELDS_SHORT,
  },
  through: "2027-12-31",
  documents: [
    "SIFMA, https://www.sifma.org/resources/general/holiday-schedule/",
    "For London, https://www.gov.uk/bank-holidays.json",
    PYTH,
  ],
}

/** One chart a day, of the 24 hours up to its close. */
const daily = (ticker: string, close: number = FIVE_PM): MinuteCharts => ({
  ticker,
  closes: [close],
  spanMs: DAY,
})

/** One chart a week, of the seven days up to its close. */
const weekly = (ticker: string): MinuteCharts => ({
  ticker,
  closes: [FIVE_PM],
  spanMs: 7 * DAY,
  isWeekly: true,
})

/** An event closes every hour and its chart covers six, so these are enough for a day. */
const hourly = (
  ticker: string,
  closes: readonly number[] = [360, 720, FIVE_PM, MIDNIGHT]
): MinuteCharts => ({ ticker, closes, spanMs: 6 * HOUR })

const priced = (
  id: string,
  name: string,
  tradingHours: PriceCalendar,
  seconds: string | null,
  minutes: MinuteCharts
): UnderlyingChart => ({
  id,
  name,
  source: "pyth",
  tradingHours,
  seconds,
  minutes,
})

const currency = (
  id: string,
  name: string,
  seconds: string | null,
  minutes: MinuteCharts,
  tradingHours: PriceCalendar = CURRENCIES
): UnderlyingChart => priced(id, name, tradingHours, seconds, minutes)

/** What is saved first when time is short: those with 15-minute contracts, then the others. Many of these have charts by the second all the same. */
export const UNDERLYING_CHARTS: readonly UnderlyingChart[] = [
  {
    id: "INX",
    name: "S&P 500",
    source: "spdji",
    tradingHours: STOCKS,
    seconds: "KXINX15M",
    minutes: daily("KXINX-{yy}{MON}{dd}H{HH}{mm}", 960),
    closingMs: 5 * MINUTE,
  },
  {
    id: "NDQ",
    name: "Nasdaq 100",
    source: "nasdaq",
    tradingHours: STOCKS,
    // No contract is listed in this series.
    seconds: "KXNDQ15M",
    isLiveOnly: true,
    minutes: daily("KXNASDAQ100-{yy}{MON}{dd}H{HH}{mm}", 960),
    closingMs: 5 * MINUTE,
  },
  priced(
    "GOLD",
    "Gold",
    METALS,
    "KXGOLD15M",
    daily("KXGOLDD-{yy}{MON}{dd}{HH}")
  ),
  priced(
    "SILVER",
    "Silver",
    METALS,
    "KXSILVER15M",
    daily("KXSILVERD-{yy}{MON}{dd}{HH}")
  ),
  priced(
    "COPPER",
    "Copper",
    METALS,
    "KXCOPPER15M",
    daily("KXCOPPERD-{yy}{MON}{dd}{HH}")
  ),
  priced(
    "PLATINUM",
    "Platinum",
    METALS,
    "KXPLATINUM15M",
    hourly("KXPLATINUMH-{yy}{MON}{dd}{HH}")
  ),
  priced(
    "PALLADIUM",
    "Palladium",
    METALS,
    "KXPALLADIUM15M",
    hourly("KXPALLADIUMH-{yy}{MON}{dd}{HH}")
  ),
  // Not KXWTI: that series draws one value a day.
  priced(
    "WTI",
    "WTI crude oil",
    ENERGY,
    "KXWTI15M",
    hourly("KXWTIH-{yy}{MON}{dd}{HH}")
  ),
  priced(
    "BRENT",
    "Brent crude oil",
    ENERGY,
    "KXBRENT15M",
    daily("KXBRENTD-{yy}{MON}{dd}{HH}")
  ),
  priced(
    "NATGAS",
    "US natural gas",
    ENERGY,
    "KXNATGAS15M",
    daily("KXNATGASD-{yy}{MON}{dd}{HH}")
  ),
  priced(
    "US2Y",
    "US 2-year yield",
    YIELDS,
    "KX2YRRATE15M",
    hourly("KX2YRRATEH-{dd}{MON}{yy}{HH}", [480, 840, FIVE_PM])
  ),
  priced(
    "US5Y",
    "US 5-year yield",
    YIELDS,
    "KX5YRRATE15M",
    hourly("KX5YRRATEH-{dd}{MON}{yy}{HH}", [480, 840, FIVE_PM])
  ),
  priced(
    "US10Y",
    "US 10-year yield",
    YIELDS,
    "KX10YRRATE15M",
    hourly("KX10YRRATEH-{dd}{MON}{yy}{HH}", [480, 840, FIVE_PM])
  ),
  priced(
    "US30Y",
    "US 30-year yield",
    YIELDS,
    "KX30YRRATE15M",
    hourly("KX30YRRATEH-{dd}{MON}{yy}{HH}", [480, 840, FIVE_PM])
  ),
  currency(
    "EURUSD",
    "Euro in US dollars",
    "KXEURUSD15M",
    weekly("KXEURUSDAW-{yy}{MON}{dd}")
  ),
  currency(
    "GBPUSD",
    "British pound in US dollars",
    "KXGBPUSD15M",
    daily("KXGBPUSDAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDJPY",
    "US dollar in Japanese yen",
    "KXUSDJPY15M",
    daily("KXUSDJPYAD-{yy}{MON}{dd}")
  ),
  currency(
    "AUDUSD",
    "Australian dollar in US dollars",
    "KXAUDUSD15M",
    daily("KXAUDUSDAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDCAD",
    "US dollar in Canadian dollars",
    "KXUSDCAD15M",
    daily("KXUSDCADAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDMXN",
    "US dollar in Mexican pesos",
    "KXUSDMXN15M",
    daily("KXUSDMXNAD-{yy}{MON}{dd}")
  ),

  priced(
    "US7Y",
    "US 7-year yield",
    YIELDS,
    null,
    hourly("KX7YRRATEH-{dd}{MON}{yy}{HH}", [480, 840, FIVE_PM])
  ),
  priced(
    "TTF",
    "Dutch natural gas",
    DUTCH_GAS,
    null,
    daily("KXTTFD-{dd}{MON}{yy}{HH}{mm}", FIVE_PM - 1)
  ),
  currency(
    "NZDUSD",
    "New Zealand dollar in US dollars",
    null,
    daily("KXNZDUSDAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDBRL",
    "US dollar in Brazilian reais",
    null,
    daily("KXUSDBRLAD-{yy}{MON}{dd}"),
    BRAZIL
  ),
  currency(
    "USDCHF",
    "US dollar in Swiss francs",
    null,
    daily("KXUSDCHFAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDCNH",
    "US dollar in offshore yuan",
    "KXUSDCNH15M",
    daily("KXUSDCNHAD-{yy}{MON}{dd}"),
    CURRENCIES_WITH_BREAK
  ),
  // These events close at 10:29 AM in winter: the ticker only says the day.
  currency(
    "USDCNY",
    "US dollar in onshore yuan",
    "KXUSDCNY15M",
    daily("KXUSDCNYAD-{yy}{MON}{dd}", 690),
    SHANGHAI
  ),
  currency(
    "USDCZK",
    "US dollar in Czech koruna",
    "KXUSDCZK15M",
    daily("KXUSDCZKAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDHKD",
    "US dollar in Hong Kong dollars",
    "KXUSDHKD15M",
    daily("KXUSDHKDAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDHUF",
    "US dollar in Hungarian forints",
    "KXUSDHUF15M",
    daily("KXUSDHUFAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDIDR",
    "US dollar in Indonesian rupiah",
    "KXUSDIDR15M",
    daily("KXUSDIDRAD-{yy}{MON}{dd}"),
    CURRENCIES_WITH_BREAK
  ),
  currency(
    "USDINR",
    "US dollar in Indian rupees",
    "KXUSDINR15M",
    daily("KXUSDINRAD-{yy}{MON}{dd}"),
    CURRENCIES_WITH_BREAK
  ),
  currency(
    "USDKRW",
    "US dollar in South Korean won",
    "KXUSDKRW15M",
    daily("KXUSDKRWAD-{yy}{MON}{dd}"),
    CURRENCIES_WITH_BREAK
  ),
  currency(
    "USDMYR",
    "US dollar in Malaysian ringgit",
    "KXUSDMYR15M",
    daily("KXUSDMYRAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDNOK",
    "US dollar in Norwegian kroner",
    null,
    daily("KXUSDNOKAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDPHP",
    "US dollar in Philippine pesos",
    "KXUSDPHP15M",
    daily("KXUSDPHPAD-{yy}{MON}{dd}"),
    CURRENCIES_WITH_BREAK
  ),
  currency(
    "USDPLN",
    "US dollar in Polish zloty",
    "KXUSDPLN15M",
    daily("KXUSDPLNAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDSEK",
    "US dollar in Swedish kronor",
    null,
    weekly("KXUSDSEKAW-{yy}{MON}{dd}")
  ),
  currency(
    "USDSGD",
    "US dollar in Singapore dollars",
    "KXUSDSGD15M",
    daily("KXUSDSGDAD-{yy}{MON}{dd}")
  ),
  currency(
    "USDTHB",
    "US dollar in Thai baht",
    "KXUSDTHB15M",
    daily("KXUSDTHBAD-{yy}{MON}{dd}"),
    THAILAND
  ),
  currency(
    "USDTRY",
    "US dollar in Turkish lira",
    "KXUSDTRY15M",
    daily("KXUSDTRYAD-{yy}{MON}{dd}"),
    TURKEY
  ),
  currency(
    "USDTWD",
    "US dollar in Taiwan dollars",
    "KXUSDTWD15M",
    daily("KXUSDTWDAD-{yy}{MON}{dd}"),
    CURRENCIES_WITH_BREAK
  ),
  currency(
    "USDZAR",
    "US dollar in South African rand",
    "KXUSDZAR15M",
    daily("KXUSDZARAD-{yy}{MON}{dd}"),
    CURRENCIES_WITH_BREAK
  ),
]

/** The row of an underlying. Null for an id that has none, as a coin's. */
export const underlyingChartOf = (id: string): UnderlyingChart | null =>
  UNDERLYING_CHARTS.find((row) => row.id === id) ?? null

/**
 * Why nobody can trust the hours of a row up to a day: its holidays are looked up to an
 * earlier one. With what to do. Null when they reach that day.
 */
export function calendarProblem(
  { id, name, tradingHours: { through, documents } }: UnderlyingChart,
  day: string
): string | null {
  if (through === null || through >= day) return null
  return `${name} (${id}) has its holidays up to ${through}, and not up to ${day}. Add the later ones to its "days" in packages/kalshi/src/underlying-charts.ts and move "through". They stand in: ${documents.join("; ")}.`
}
