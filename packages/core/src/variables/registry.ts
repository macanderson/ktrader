/**
 * The registry of variables: one entry each, whose code runs in a study and in the bot.
 * README.md beside it says how to add one.
 *
 * Nothing here looks at the clock for a reason to act: a variable measures movement. Each is
 * read against the asset's own past, never in dollars, contracts or seconds that were found on
 * another asset. A variable is no strategy: nothing trades on one until a new strategy version
 * reads it and somebody chooses that version.
 */
import { bookChangesOf } from "./book-change-variables"
import { bookStateOf } from "./book-state-variables"
import { moreBookOf } from "./book-variables"
import { clockOf } from "./clock-variables"
import { contractOf } from "./contract-variables"
import { spreadOf } from "./history"
import { moreIndexOf } from "./index-variables"
import type { ReadsFrom } from "./look-back"
import { minutesOf } from "./minute-variables"
import { moreTradesOf } from "./trade-variables"
import type { Stream } from "./events"
import { COUNTING } from "./past"
import { checkSettings } from "./settings"
import type { VariableSettings } from "./settings"
import type { Inputs, LastTrades, OrderSum, View } from "./view"
import type { Timetable } from "../trading-hours"
import { CONTRACT } from "../units"

export interface Variable {
  /** Lower case with underscores: with the version it is the name of a column. */
  name: string
  /** Goes up with every change of the code that can change a number. The old entry stays while something reads it. */
  version: number
  /** One value for each market, or one for each index. */
  of: "market" | "index"
  /** What it reads, and how many seconds old each is when a bot can read it. */
  inputs: Inputs
  /** From when on it reads an input that it does not only read at its age: `look-back.ts`. Left out: each at its age alone. */
  readsFrom?: Readonly<Partial<Record<Stream, ReadsFrom>>>
  /** What `raw` is counted in. */
  rawUnit: string
  /**
   * What the value is counted in, so that it means the same on every asset. `usual`: a multiple of
   * the raw number's average size at the same hour of the past days. `itself`: the same as the raw number, which
   * means the same everywhere: a share, the price of a contract that pays $1, or a time by the clock. One in dollars of
   * the underlying, such as a strike, says so in `rawUnit`: it compares within one underlying alone.
   */
  unit: "usual" | "itself"
  meaning: string
  /** The raw number of this second. Null when it is not known for sure. */
  raw(view: View): number | null
}

export interface Registry {
  /** Which variables, versions, settings and way of counting made a number. Two with the same id make the same numbers. */
  id: string
  settings: VariableSettings
  variables: readonly Variable[]
}

/** The name of its column in the table. A new version is a new column. */
export const columnOf = ({
  name,
  version,
}: Pick<Variable, "name" | "version">): string => `${name}_v${version}`

const shareOf = (part: number | undefined, whole: number): number | null =>
  part === undefined || whole === 0 ? null : part / whole

const SIDES = ["buy", "sell"] as const
const WHO = {
  buy: "Buys that lifted the ask",
  sell: "Sells that hit the bid",
} as const
const COUNTS = {
  orders: (sum: OrderSum) => sum.orders,
  contracts: (sum: OrderSum) => sum.qty / CONTRACT,
} as const
const COUNTED = ["orders", "contracts"] as const

/** Speed over each span, and how much it changed against the span before. */
function speeds(
  spans: readonly number[],
  age: number,
  base: Omit<Variable, "raw" | "unit" | "version" | "readsFrom">,
  speed: (view: View, from: number, to: number) => number | null
): Variable[] {
  /** Every input from this many seconds ago on. */
  const readsFrom = (ago: number): Variable["readsFrom"] =>
    Object.fromEntries(Object.keys(base.inputs).map((one) => [one, { ago }]))
  return spans.flatMap((span): Variable[] => [
    {
      ...base,
      version: 1,
      unit: "usual",
      name: `${base.name}_${span}s`,
      readsFrom: readsFrom(age + span),
      meaning: `${base.meaning}, over the last ${span} s.`,
      raw: (view) => speed(view, age + span, age),
    },
    {
      ...base,
      version: 1,
      unit: "usual",
      name: `${base.name}_change_${span}s`,
      readsFrom: readsFrom(age + 2 * span),
      meaning: `${base.meaning}: the last ${span} s less the ${span} s before them.`,
      raw(view) {
        const now = speed(view, age + span, age)
        const before = speed(view, age + 2 * span, age + span)
        return now === null || before === null ? null : now - before
      },
    },
  ])
}

function ordersOf({ ageSeconds, spansSeconds }: VariableSettings): Variable[] {
  const age = ageSeconds.trades
  const inputs = { trades: age }
  return SIDES.flatMap((side) =>
    COUNTED.flatMap((counted) => {
      const count = COUNTS[counted]
      return [
        ...speeds(
          spansSeconds,
          age,
          {
            name: `${side}_${counted}_per_s`,
            of: "market",
            inputs,
            rawUnit: `${counted} a second`,
            meaning: `${WHO[side]}, in ${counted} a second`,
          },
          (view, from, to) => {
            const sums = view.orders(from, to)
            return sums && count(sums[side]) / (from - to)
          }
        ),
        ...(["big", "small"] as const).flatMap((size) =>
          spansSeconds.map((span): Variable => ({
            name: `${side}_${size}_share_of_${counted}_${span}s`,
            version: 1,
            of: "market",
            inputs,
            readsFrom: { trades: { ago: age + span } },
            rawUnit: "share",
            unit: "itself",
            meaning: `${WHO[side]}: the share of ${counted} from ${size} orders over the last ${span} s, by the sizes of the series' own past days. Null without a trade.`,
            raw(view) {
              const sum = view.orders(age + span, age)?.[side]
              const part = sum?.[size]
              return sum && part ? shareOf(count(part), count(sum)) : null
            },
          }))
        ),
      ]
    })
  )
}

function bookOf({ ageSeconds, spansSeconds }: VariableSettings): Variable[] {
  const { book } = ageSeconds
  // Trades are taken off what went, so both have to be known.
  const age = Math.max(book, ageSeconds.trades)
  const base = { version: 1, of: "market", unit: "usual" } as const
  return [
    {
      ...base,
      name: "spread",
      inputs: { book },
      rawUnit: "1/10,000 dollar",
      meaning: "Best ask less best bid. Null while a side is empty.",
      raw(view) {
        const top = view.top(book)
        return top && spreadOf(top)
      },
    },
    ...(["bid", "ask"] as const).flatMap((side): Variable[] => [
      {
        ...base,
        name: `${side}_volume`,
        inputs: { book },
        rawUnit: "contracts",
        meaning: `Contracts that wait at the best ${side}.`,
        raw(view) {
          const top = view.top(book)
          return top && (top[side]?.qty ?? 0) / CONTRACT
        },
      },
      ...speeds(
        spansSeconds,
        age,
        {
          name: `${side}_volume_came_per_s`,
          of: "market",
          inputs: { book: age },
          rawUnit: "contracts a second",
          meaning: `Contracts put to the best ${side}, a second`,
        },
        (view, from, to) => {
          const flow = view.topFlow(from, to)
          return flow && flow.came[side] / CONTRACT / (from - to)
        }
      ),
      ...speeds(
        spansSeconds,
        age,
        {
          name: `${side}_volume_pulled_per_s`,
          of: "market",
          inputs: { book: age, trades: age },
          rawUnit: "contracts a second",
          meaning: `Contracts taken away from the best ${side} a second, without what trades ate`,
        },
        (view, from, to) => {
          const flow = view.topFlow(from, to)
          const eaten = view.orders(from, to)?.[side === "ask" ? "buy" : "sell"]
          if (!flow || !eaten) return null
          // A trade and its change of the book can fall on two sides of the span's edge.
          const pulled = Math.max(0, flow.gone[side] - eaten.qty)
          return pulled / CONTRACT / (from - to)
        }
      ),
    ]),
  ]
}

function indexOf({ ageSeconds, spansSeconds }: VariableSettings): Variable[] {
  return speeds(
    spansSeconds,
    ageSeconds.index,
    {
      name: "index_move_per_s",
      of: "index",
      inputs: { index: ageSeconds.index },
      rawUnit: "share of the index a second",
      meaning: "Move of the official index a second, up above zero",
    },
    (view, from, to) => {
      const [before, now] = [view.index(from), view.index(to)]
      return before === null || now === null
        ? null
        : (now / before - 1) / (from - to)
    }
  )
}

/**
 * Volume bars. They are counted back from the last trade and not on from the open: so they are the
 * same for a bot that began to listen in the middle of a market.
 */
function barsOf({
  ageSeconds,
  spansSeconds,
  bars,
  barSeconds,
  barReachSeconds,
}: VariableSettings): Variable[] {
  const age = ageSeconds.trades
  // What the series trades in a second on average, which gives the size of a bar.
  const [buying, selling] = SIDES.map((side) =>
    columnOf({
      name: `${side}_contracts_per_s_${spansSeconds[0] ?? 0}s`,
      version: 1,
    })
  )
  const last = (view: View, count: number): LastTrades | null => {
    const [buys, sells] = [view.usual(buying ?? ""), view.usual(selling ?? "")]
    if (buys === null && sells === null) return null
    const perBar = ((buys ?? 0) + (sells ?? 0)) * barSeconds * CONTRACT
    return view.lastTrades(
      Math.max(1, Math.round(count * perBar)),
      age,
      barReachSeconds
    )
  }
  return bars.flatMap((count): Variable[] => {
    const base = {
      version: 1,
      of: "market",
      inputs: { trades: age },
      readsFrom: { trades: { ago: age + barReachSeconds } },
    } as const
    const what = `The last ${count} volume bars, each the contracts that the series trades in ${barSeconds} s on average at this hour`
    return [
      {
        ...base,
        name: `volume_bars_seconds_${count}`,
        rawUnit: "seconds",
        unit: "usual",
        meaning: `${what}: how long they took. Low is fast.`,
        raw: (view) => last(view, count)?.seconds ?? null,
      },
      {
        ...base,
        name: `volume_bars_lean_${count}`,
        rawUnit: "share",
        unit: "itself",
        meaning: `${what}: buys less sells, from -1 to 1.`,
        raw(view) {
          const bar = last(view, count)
          return (
            bar && shareOf(bar.buyQty - bar.sellQty, bar.buyQty + bar.sellQty)
          )
        },
      },
      {
        ...base,
        name: `volume_bars_move_${count}`,
        rawUnit: "1/10,000 dollar",
        unit: "usual",
        meaning: `${what}: how far the YES price moved over them.`,
        raw(view) {
          const bar = last(view, count)
          return bar && bar.lastPrice - bar.firstPrice
        },
      },
    ]
  })
}

/**
 * The variables for these settings. `only` names columns: a registry from before a variable was added is made again with
 * the columns that it had, and has the same id as long as `COUNTING` and the order of the entries stay.
 */
export const createRegistry = (
  settings: VariableSettings,
  only?: readonly string[]
): Registry =>
  registryOf(
    settings,
    [
      ...ordersOf(settings),
      ...bookOf(settings),
      ...indexOf(settings),
      ...barsOf(settings),
      // New ones come after these, never between them: the order is a part of the id.
      ...moreTradesOf(settings),
      ...moreIndexOf(settings),
      ...contractOf(settings),
      ...clockOf(settings),
      ...minutesOf(settings),
      ...moreBookOf(settings),
      ...bookStateOf(settings),
      ...bookChangesOf(settings),
    ].filter((one) => only === undefined || only.includes(columnOf(one)))
  )

const NAME = /^[a-z][a-z0-9_]*$/

/** Puts variables together and refuses a set that could not be told apart later. */
export function registryOf(
  settings: VariableSettings,
  variables: readonly Variable[]
): Registry {
  checkSettings(settings)
  const columns = new Set<string>()
  for (const variable of variables) {
    const column = columnOf(variable)
    if (!NAME.test(variable.name))
      throw new Error(`${variable.name} cannot be the name of a column.`)
    if (columns.has(column))
      throw new Error(
        `Two variables are called ${column}. Give the new one a higher version.`
      )
    columns.add(column)
    const streams = Object.keys(variable.inputs) as Stream[]
    if (streams.length === 0)
      throw new Error(`${column} does not say what it reads.`)
  }
  return { id: idOf(settings, [...columns]), settings, variables }
}

/** Written out and not hashed, so that a difference can be read. */
function idOf(settings: VariableSettings, columns: string[]): string {
  const { ageSeconds: age } = settings
  const parts = [
    `ages ${age.book}/${age.trades}/${age.index}`,
    `spans ${settings.spansSeconds.join(",")}`,
    `big ${settings.bigAbove}`,
    `small ${settings.smallBelow}`,
    `past ${settings.pastDays} days ${settings.pastAgeSeconds} s late`,
    `counts ${COUNTING}`,
    `bars ${settings.barSeconds}x${settings.bars.join(",")}`,
    `reach ${settings.barReachSeconds}`,
    // Settings that came later are named only where they are set: an id from before stays what it was.
    ...(settings.indexSpansSeconds
      ? [`index spans ${settings.indexSpansSeconds.join(",")}`]
      : []),
    ...(settings.leadingIndexes?.length
      ? [`leading ${settings.leadingIndexes.join(",")}`]
      : []),
    ...(age.facts === undefined ? [] : [`facts ${age.facts}`]),
    ...(age.minutes === undefined ? [] : [`minutes ${age.minutes}`]),
    ...(settings.minuteSpans
      ? [`minute spans ${settings.minuteSpans.join(",")}`]
      : []),
    ...(settings.stockHours
      ? [`stock hours ${checksum([hoursText(settings.stockHours)])}`]
      : []),
  ]
  return [...parts, `variables ${columns.length} ${checksum(columns)}`].join(
    "; "
  )
}

/** The same hours give the same text, in whatever order a file names them. */
function hoursText({ week, days }: Timetable): string {
  const dates = Object.keys(days).sort()
  return JSON.stringify({
    week,
    days: Object.fromEntries(dates.map((date) => [date, days[date]])),
  })
}

/** FNV-1a. It only has to tell two sets of names apart. */
function checksum(names: readonly string[]): string {
  let hash = 0x811c9dc5
  for (const letter of names.join(" "))
    hash = Math.imul(hash ^ letter.charCodeAt(0), 0x01000193) >>> 0
  return hash.toString(16).padStart(8, "0")
}
