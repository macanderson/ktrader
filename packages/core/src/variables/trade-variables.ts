/**
 * More about a market's public trades than how many there are and how big (`registry.ts`): which way they lean, how
 * their sizes spread, how far apart they come, runs on one side, sweeps, blocks and the last price. An order is the
 * trades of one side in one millisecond (`../flow/parents.ts`), here as everywhere.
 */
import type { Variable } from "./registry"
import type { VariableSettings } from "./settings"
import type { SeenOrder, View } from "./view"
import { CONTRACT } from "../units"

const QUANTILES = [10, 50, 90] as const
const SIDES = [
  ["buy", "yes", "Buys that lifted the ask"],
  ["sell", "no", "Sells that hit the bid"],
] as const

const contractsOf = (orders: readonly SeenOrder[]): number =>
  orders.reduce((sum, { qty }) => sum + qty, 0) / CONTRACT

/** The size that this share of the orders does not exceed: the nearest rank, so it is the size of one of them. */
function sizeAt(percent: number, orders: readonly SeenOrder[]): number | null {
  const sizes = orders.map(({ qty }) => qty).sort((a, b) => a - b)
  const qty = sizes[Math.ceil((percent / 100) * sizes.length) - 1]
  return qty === undefined ? null : qty / CONTRACT
}

/** The last orders in a row on one side, buys above zero. Null when the row may go on beyond what is known. */
function runOf(
  view: View,
  { to, reach }: { to: number; reach: number },
  size: (order: SeenOrder) => number
): number | null {
  const { orders, isWhole } = view.ordersBack(to, reach)
  let side: SeenOrder["taker"] | null = null
  let run = 0
  const signed = () => (side === "no" ? -run : run)
  for (const order of orders) {
    side ??= order.taker
    if (order.taker !== side) return signed()
    run += size(order)
  }
  return isWhole ? signed() : null
}

export function moreTradesOf({
  ageSeconds,
  spansSeconds,
  barReachSeconds,
}: VariableSettings): Variable[] {
  const age = ageSeconds.trades
  const common = {
    version: 1,
    of: "market",
    inputs: { trades: age },
    unit: "usual",
  } as const
  const last = { to: age, reach: barReachSeconds }
  const base = {
    ...common,
    readsFrom: { trades: { ago: last.to + last.reach } },
  }
  const reached = `Looks back ${barReachSeconds} s at most`

  const overSpans = spansSeconds.flatMap((span): Variable[] => {
    const [from, over] = [age + span, `over the last ${span} s`]
    const base = { ...common, readsFrom: { trades: { ago: from } } }
    const list = (view: View) => view.orderList(from, age)
    return [
      {
        ...base,
        name: `trade_lean_${span}s`,
        rawUnit: "share",
        unit: "itself",
        meaning: `Contracts bought less contracts sold, as a share of both, ${over}: from -1 to 1. Null without a trade.`,
        raw(view) {
          const sums = view.orders(from, age)
          const both = sums && sums.buy.qty + sums.sell.qty
          return both ? (sums.buy.qty - sums.sell.qty) / both : null
        },
      },
      ...QUANTILES.map((percent): Variable => ({
        ...base,
        name: `order_size_p${percent}_${span}s`,
        rawUnit: "contracts",
        meaning: `The size that ${percent}% of the orders ${over} did not exceed. Null without a trade.`,
        raw(view) {
          const orders = list(view)
          return orders && sizeAt(percent, orders)
        },
      })),
      {
        ...base,
        name: `seconds_between_orders_${span}s`,
        rawUnit: "seconds",
        meaning: `Average time from one order to the next ${over}. Null with fewer than two.`,
        raw(view) {
          const orders = list(view)
          const [first, newest] = [orders?.[0], orders?.at(-1)]
          return !orders || !first || !newest || orders.length < 2
            ? null
            : (newest.ts - first.ts) / 1_000 / (orders.length - 1)
        },
      },
      {
        ...base,
        name: `trades_per_order_${span}s`,
        rawUnit: "trades",
        meaning: `In how many trades an order ${over} was filled, on average: how many waiting orders it met. Null without a trade.`,
        raw(view) {
          const orders = list(view)
          return orders?.length
            ? orders.reduce((sum, { prints }) => sum + prints, 0) /
                orders.length
            : null
        },
      },
      ...SIDES.map(([side, taker, who]): Variable => ({
        ...base,
        name: `${side}_sweeps_per_s_${span}s`,
        rawUnit: "orders a second",
        meaning: `${who} at three prices or more, in orders a second ${over}.`,
        raw(view) {
          const orders = list(view)
          return (
            orders &&
            orders.filter((one) => one.sweep && one.taker === taker).length /
              span
          )
        },
      })),
      ...SIDES.map(([side, taker, who]): Variable => ({
        ...base,
        name: `${side}_sweep_share_of_contracts_${span}s`,
        rawUnit: "share",
        unit: "itself",
        meaning: `${who}: the share of contracts ${over} from orders at three prices or more. Null without a trade.`,
        raw(view) {
          const orders = list(view)?.filter((one) => one.taker === taker)
          return orders?.length
            ? contractsOf(orders.filter(({ sweep }) => sweep)) /
                contractsOf(orders)
            : null
        },
      })),
      {
        ...base,
        name: `block_contracts_per_s_${span}s`,
        rawUnit: "contracts a second",
        meaning: `Contracts of block trades a second ${over}. They are agreed off the book and are in no other variable.`,
        raw(view) {
          const qty = view.blockQty(from, age)
          return qty === null ? null : qty / CONTRACT / span
        },
      },
    ]
  })

  return [
    ...overSpans,
    {
      ...base,
      name: "run_of_orders",
      rawUnit: "orders",
      meaning: `How many of the newest orders in a row are on one side: buys above zero, sells below. ${reached}.`,
      raw: (view) => runOf(view, last, () => 1),
    },
    {
      ...base,
      name: "run_of_contracts",
      rawUnit: "contracts",
      meaning: `The contracts of that row. ${reached}.`,
      raw(view) {
        const run = runOf(view, last, ({ qty }) => qty)
        return run === null ? null : run / CONTRACT
      },
    },
    {
      ...base,
      name: "seconds_since_order",
      rawUnit: "seconds",
      meaning: `Time since the newest order. ${reached}, and is null without one.`,
      raw(view) {
        for (const { ts } of view.ordersBack(last.to, last.reach).orders)
          return view.secondsSince(ts)
        return null
      },
    },
    {
      ...base,
      name: "last_trade_price",
      rawUnit: "1/10,000 dollar",
      unit: "itself",
      meaning: `YES price of the newest trade: where the newest order ended. ${reached}, and is null without one.`,
      raw(view) {
        for (const one of view.ordersBack(last.to, last.reach).orders)
          return one.worstPrice
        return null
      },
    },
  ]
}
