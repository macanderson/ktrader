/** Good orders with one thing broken at a time. Whatever is broken, the answer has to be a no. */
import { describe, expect, it } from "vitest"

import { DEFAULT_LIMITS } from "../bot"
import type { Side } from "../market"
import type { BookSide, OrderRequest } from "../orders"
import { market, OPEN, orderWith, requestWith } from "../sim/testing"
import { createRandom } from "../testing/random"
import { CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import { openAccount, recordFill, recordResult, totalPnl } from "./account"
import type { Account, OpenOrder } from "./account"
import { checkOrder } from "./limits"
import type { OrderContext } from "./limits"

/** How many good orders are made up. Each one is broken in every way on the list. */
const CASES = 150

interface Case {
  request: OrderRequest
  context: OrderContext
  /** Whether the order can open a position or add to one. Only then can a limit be in its way. */
  opens: boolean
}

type Path = readonly (string | number)[]

/** Stands for a field that is not there at all. */
const MISSING = Symbol("missing")

/** A copy with one field changed or taken out. */
function setAt(target: unknown, path: Path, value: unknown): unknown {
  const [key, ...rest] = path
  if (key === undefined) return value
  if (Array.isArray(target)) {
    const copy: unknown[] = [...(target as unknown[])]
    copy[Number(key)] = setAt(copy[Number(key)], rest, value)
    return copy
  }
  const copy = { ...(target as Record<string, unknown>) }
  if (rest.length === 0 && value === MISSING) delete copy[key]
  else copy[key] = setAt(copy[key], rest, value)
  return copy
}

/** An order and everything around it that the limits have nothing against. */
function goodCase(seed: number): Case {
  const random = createRandom(seed)
  const pick = (limit: number): number => Math.floor(random.uniform() * limit)
  const side = (): BookSide => (pick(2) === 0 ? "bid" : "ask")
  const cents = (): number => (20 + pick(61)) * 100
  const now = OPEN + 60_000 + pick(600) * 1_000 + pick(1_000)

  let fills = 0
  const filled = (
    account: Account,
    ticker: string,
    book: BookSide,
    contracts: number,
    ts: number
  ): Account =>
    recordFill(account, {
      id: `fill-${++fills}`,
      orderId: "exchange-0",
      clientId: "run-0",
      ticker,
      book,
      price: cents(),
      qty: contracts * CONTRACT,
      maker: pick(2) === 0,
      fee: pick(20_000),
      ts,
    })
  const result = (): Side => (pick(2) === 0 ? "yes" : "no")

  // Two markets that are over, so that there is a profit or a loss and a best point.
  let account = openAccount(100 * DOLLAR)
  account = filled(account, "TEST-8", side(), 1 + pick(2), now - 7_200_000)
  account = recordResult(account, "TEST-8", result(), now - 6_300_000)
  account = filled(account, "TEST-9", side(), 1 + pick(2), now - 3_600_000)
  account = recordResult(account, "TEST-9", result(), now - 2_700_000)
  // Something held on another market, and an order that waits on a third.
  account = filled(account, "TEST-2", side(), 1 + pick(3), now - 5_000)
  const waiting = 1 + pick(3)
  const other = orderWith({
    clientId: "run-0",
    ticker: "TEST-3",
    book: side(),
    price: cents(),
    qty: waiting * CONTRACT,
    filledQty: pick(waiting * CONTRACT),
    status: (["pending", "resting", "unknown"] as const)[pick(3)],
  })

  const kind = (["wait", "take", "close", "offer"] as const)[pick(4)]
  const expiresTs = Math.ceil((now + 1 + pick(9_000)) / 1_000) * 1_000
  const book = side()
  let request = requestWith({
    book,
    price: cents(),
    qty: (1 + pick(3)) * CONTRACT,
    postOnly: kind !== "take",
    expiresTs,
  })
  if (kind === "close" || kind === "offer") {
    // It holds three contracts of the side that this order sells.
    account = filled(account, "TEST-1", book === "ask" ? "bid" : "ask", 3, now)
    if (kind === "close")
      request = {
        ...request,
        qty: pick(2) === 0 ? 3 * CONTRACT : 1 + pick(3 * CONTRACT),
        tif: "ioc",
        postOnly: false,
        reduceOnly: true,
        expiresTs: null,
      }
  }

  return {
    request,
    context: {
      now,
      spec: market(),
      quoteAgeMs: pick(1_500),
      account,
      orders: [other],
      sentTimes: Array.from({ length: 1 + pick(3) }, () => now - pick(50_000)),
      limits: DEFAULT_LIMITS,
    },
    opens: kind === "wait" || kind === "take",
  }
}

/** Everything that is not a number, or not one to count with. */
const NO_NUMBER = [
  MISSING,
  undefined,
  null,
  NaN,
  Infinity,
  -Infinity,
  "1",
  true,
  {},
  [],
] as const
const NO_TEXT = [MISSING, undefined, null, "", 7, {}] as const
const NO_RECORD = [MISSING, undefined, null, 7, "x", []] as const
const NO_LIST = [MISSING, undefined, null, 7, "x", {}] as const
const NO_SWITCH = [MISSING, undefined, null, 0, 1, "true", "false"] as const

/** Every way to break one field of this order or of what surrounds it. */
function waysToBreak({
  request,
  context,
  opens,
}: Case): [Path, readonly unknown[]][] {
  const { now, spec, account, limits } = context
  const { price, qty, tif, expiresTs } = request
  const waits = tif === "gtc"
  const { cash, start, fees, peak } = account
  const total = totalPnl(account)
  const day = Object.keys(account.days)[0] ?? ""
  const held = Object.keys(account.positions).filter(
    (ticker) => account.positions[ticker]?.qty !== 0
  )
  const [other] = context.orders
  if (!other || !limits) throw new Error("The case is not complete.")

  const inRequest: [keyof OrderRequest, readonly unknown[]][] = [
    ["clientId", [...NO_TEXT, "a b", "a.b", "x".repeat(65), other.clientId]],
    ["ticker", [...NO_TEXT, "TEST-7"]],
    ["book", [...NO_TEXT, "buy", "BID", "yes", true]],
    [
      "price",
      // Between 10 and 90 cents this market takes whole cents only.
      [...NO_NUMBER, 0, PRICE_ONE, -price, price + 0.5, price + 50, 2 ** 53],
    ],
    ["qty", [...NO_NUMBER, 0, -qty, qty + 0.5, 2 ** 53]],
    ["tif", [...NO_TEXT, "day", "GTC", "fok", waits ? "ioc" : "gtc"]],
    ["postOnly", [...NO_SWITCH, ...(waits ? [] : [true])]],
    // Only an order that fills at once can be limited to closing, and that one has to be.
    ["reduceOnly", [...NO_SWITCH, waits]],
    [
      "expiresTs",
      [
        ...[MISSING, undefined, NaN, Infinity, "1", {}, true],
        ...(expiresTs === null
          ? [Math.ceil((now + 5_000) / 1_000) * 1_000]
          : [
              null,
              expiresTs + 500,
              expiresTs + 0.5,
              expiresTs - 10_000,
              expiresTs + 11_000,
              -expiresTs,
            ]),
      ],
    ],
    ["reason", NO_TEXT],
  ]

  const inSpec: [Path, readonly unknown[]][] = [
    [[], [MISSING, undefined, null, 7, "TEST-1", [], {}]],
    [["ticker"], [...NO_TEXT, "TEST-7"]],
    [
      ["status"],
      [...NO_TEXT, "unopened", "paused", "closed", "determined", "settled"],
    ],
    [["status"], ["OPEN", 1, true]],
    [["result"], [MISSING, undefined, "yes", "no", 0, ""]],
    [["openTs"], [...NO_NUMBER, now + 1, spec.openTs + 0.5]],
    [
      ["closeTs"],
      [
        ...[...NO_NUMBER, now, now - 1, spec.closeTs + 0.5],
        ...(expiresTs === null ? [] : [expiresTs - 1]),
      ],
    ],
    [
      ["bands"],
      [
        ...NO_LIST,
        [],
        [null],
        [7],
        [{}],
        [{ from: 10, to: 9_990 }],
        [{ from: 10, to: 9_990, step: 0 }],
        [{ from: 10, to: 9_990, step: -10 }],
        [{ from: 10, to: 9_990, step: NaN }],
        [{ from: 10, to: 9_990, step: 0.5 }],
        [{ from: NaN, to: 9_990, step: 10 }],
        [{ from: 10, to: "9990", step: 10 }],
        [{ from: 9_990, to: 10, step: 10 }],
        [{ from: price + 10, to: 9_990, step: 10 }],
      ],
    ],
    [["fees"], [...NO_RECORD, {}]],
    [
      ["fees", "kind"],
      [...NO_TEXT, "cubic", ...(opens ? ["flat"] : [])],
    ],
    [
      ["fees", "multiplier"],
      [...NO_NUMBER, -1, ...(opens ? [1.01, 2] : [])],
    ],
  ]

  const inAccount: [Path, readonly unknown[]][] = [
    [[], [...NO_RECORD, {}]],
    [["start"], [...NO_NUMBER, start + 0.5, start + 1, start - 1]],
    [["cash"], [...NO_NUMBER, cash + 0.5, cash + 1, cash - 1, 2 ** 53]],
    [["fees"], [...NO_NUMBER, fees + 0.5]],
    [
      ["peak"],
      [
        ...[...NO_NUMBER, -1, peak + 0.5, total - 1],
        // So far below its best point that nothing new may be opened.
        ...(opens ? [total + DEFAULT_LIMITS.maxDrawdown] : []),
      ],
    ],
    [["positions"], NO_RECORD],
    [["days"], NO_RECORD],
    [
      ["days", day],
      [
        ...NO_NUMBER,
        (account.days[day] ?? 0) + 0.5,
        (account.days[day] ?? 0) + 1,
      ],
    ],
    [["results"], NO_RECORD],
    // A payout between yes and no is a whole price: more than nothing, less than a dollar.
    [
      ["results", "TEST-8"],
      [
        ...[undefined, null, "", "maybe", true, "1", {}, NaN, Infinity],
        ...[0, -1, 0.5, PRICE_ONE, PRICE_ONE + 1],
      ],
    ],
    [
      ["results", spec.ticker],
      ["yes", "no"],
    ],
    [["settled"], NO_RECORD],
    [
      ["settled", "TEST-8"],
      [MISSING, undefined, null, 7, "x", []],
    ],
    // A market without a result cannot have been paid out.
    [["settled", "TEST-7"], [{ ts: 0, qty: 0, cost: 0 }]],
    [
      ["settled", "TEST-8", "ts"],
      [...NO_NUMBER, 0.5],
    ],
    [
      ["settled", "TEST-8", "qty"],
      [...NO_NUMBER, 0.5],
    ],
    [
      ["settled", "TEST-8", "cost"],
      [...NO_NUMBER, -1, 0.5, 3 * CONTRACT * PRICE_ONE + 1],
    ],
    [["fillIds"], NO_LIST],
    // Books that were saved before the fills were kept do not have this one.
    [["trades"], [null, 7, "x", []]],
    [
      ["trades", "TEST-8"],
      [undefined, null, 7, "x", [], {}],
    ],
    [["trades", "TEST-8", "base"], NO_RECORD],
    [["trades", "TEST-8", "fills"], NO_LIST],
    ...held.flatMap((ticker): [Path, readonly unknown[]][] => {
      const at = account.positions[ticker]
      if (!at) return []
      const all = Math.abs(at.qty) * PRICE_ONE
      return [
        [
          ["positions", ticker],
          [undefined, null, 7, "x", [], {}],
        ],
        [
          ["positions", ticker, "ticker"],
          [...NO_TEXT, "TEST-7"],
        ],
        [
          ["positions", ticker, "qty"],
          [...NO_NUMBER, at.qty + 0.5, 0],
        ],
        [
          ["positions", ticker, "cost"],
          [...NO_NUMBER, -1, -at.cost, at.cost + 0.5, at.cost + 1, all + 1],
        ],
        [
          ["positions", ticker, "realized"],
          [...NO_NUMBER, at.realized + 0.5],
        ],
        [
          ["positions", ticker, "fees"],
          [...NO_NUMBER, at.fees + 0.5],
        ],
      ]
    }),
  ]

  const inOrder: [keyof OpenOrder, readonly unknown[]][] = [
    ["clientId", [...NO_TEXT, request.clientId]],
    ["ticker", NO_TEXT],
    ["book", [...NO_TEXT, "buy", "BID", true]],
    [
      "price",
      [...NO_NUMBER, 0, PRICE_ONE, -other.price, other.price + 0.5, 2 ** 53],
    ],
    [
      "qty",
      [...NO_NUMBER, 0, -other.qty, other.qty + 0.5, other.filledQty - 1],
    ],
    ["filledQty", [...NO_NUMBER, -1, 0.5, other.qty + 1, 2 ** 53]],
    ["status", [...NO_TEXT, "open", "RESTING", "done", true]],
    ["reduceOnly", NO_SWITCH],
    // This one may be missing. It may not be anything else than a count.
    [
      "mayHaveClosed",
      [null, NaN, Infinity, "1", true, {}, [], -1, 0.5, 2 ** 53],
    ],
  ]

  const inContext: [Path, readonly unknown[]][] = [
    [["now"], [...NO_NUMBER, spec.openTs - 1, spec.closeTs, spec.closeTs + 1]],
    [
      ["quoteAgeMs"],
      [
        ...[
          MISSING,
          undefined,
          null,
          NaN,
          Infinity,
          -Infinity,
          "100",
          true,
          {},
        ],
        ...[-1_001, -60_000],
        ...(opens ? [DEFAULT_LIMITS.maxQuoteAgeMs + 1] : []),
      ],
    ],
    [["orders"], NO_LIST],
    [
      ["orders", 0],
      [undefined, null, 7, "x", [], {}],
    ],
    [["sentTimes"], NO_LIST],
    [
      ["sentTimes", 0],
      [undefined, null, NaN, Infinity, -Infinity, "1", {}],
    ],
    [["limits"], [...NO_RECORD, {}]],
    ...Object.keys(limits).map((name): [Path, readonly unknown[]] => [
      ["limits", name],
      // Null is no broken limit: the owner has not set it.
      [...NO_NUMBER.filter((value) => value !== null), -1],
    ]),
    ...inSpec.map(([path, values]): [Path, readonly unknown[]] => [
      ["spec", ...path],
      values,
    ]),
    ...inAccount.map(([path, values]): [Path, readonly unknown[]] => [
      ["account", ...path],
      values,
    ]),
    ...inOrder.map(([name, values]): [Path, readonly unknown[]] => [
      ["orders", 0, name],
      values,
    ]),
  ]

  return [
    [["request"], [undefined, null, 7, "x", []]],
    [["context"], [undefined, null, 7, "x", []]],
    ...inRequest.map(([name, values]): [Path, readonly unknown[]] => [
      ["request", name],
      values,
    ]),
    ...inContext.map(([path, values]): [Path, readonly unknown[]] => [
      ["context", ...path],
      values,
    ]),
  ]
}

const show = (value: unknown): string =>
  value === MISSING
    ? "nothing at all"
    : typeof value === "number" || value === undefined
      ? String(value)
      : JSON.stringify(value)

describe("a good order with one thing broken", () => {
  const cases = Array.from({ length: CASES }, (_, seed) => goodCase(seed + 1))

  it("starts out as an order that the limits let through", () => {
    for (const { request, context } of cases)
      expect(checkOrder(request, context)).toEqual({ ok: true })
    // Every kind of order is among them, with and without something to close.
    const kinds = new Set(
      cases.map(({ request: { tif, postOnly }, opens }) =>
        [tif, postOnly, opens].join()
      )
    )
    expect(kinds.size).toBe(4)
  })

  it("is never let through, and never makes the check fail", () => {
    const passed: string[] = []
    let tried = 0
    cases.forEach((good, number) => {
      for (const [path, values] of waysToBreak(good))
        for (const value of values) {
          const broken = setAt(good, path, value) as Case
          tried++
          const check = checkOrder(broken.request, broken.context)
          if (check.ok || check.reason === "")
            passed.push(
              `case ${number + 1}: ${path.join(".")} = ${show(value)}`
            )
        }
    })
    expect(passed).toEqual([])
    expect(tried).toBeGreaterThan(CASES * 500)
  })

  it("has a way to break every field that an order and its surroundings have", () => {
    const [good] = cases
    if (!good) throw new Error("There is no case.")
    const broken = new Set(waysToBreak(good).map(([path]) => path.join(".")))
    const { request, context } = good
    const fields = [
      ...Object.keys(request).map((name) => `request.${name}`),
      ...Object.keys(context).map((name) => `context.${name}`),
      ...Object.keys(context.account).map((name) => `context.account.${name}`),
      ...Object.keys(DEFAULT_LIMITS).map((name) => `context.limits.${name}`),
      ...Object.keys(context.spec.fees).map(
        (name) => `context.spec.fees.${name}`
      ),
    ]
    expect(fields.filter((field) => !broken.has(field))).toEqual([])
  })

  it("says in words what is wrong", () => {
    const [good] = cases
    if (!good) throw new Error("There is no case.")
    const reasonFor = (path: Path, value: unknown): string | null => {
      const broken = setAt(good, path, value) as Case
      const check = checkOrder(broken.request, broken.context)
      return check.ok ? null : check.reason
    }
    expect(reasonFor(["request", "book"], MISSING)).toBe(
      "The order has no valid side."
    )
    expect(reasonFor(["request", "clientId"], MISSING)).toBe(
      "The order has no usable id."
    )
    expect(reasonFor(["request", "tif"], MISSING)).toBe(
      "The order does not say how long it may wait."
    )
    expect(reasonFor(["request", "qty"], -100)).toBe(
      "The order has no valid size."
    )
    expect(reasonFor(["request", "postOnly"], MISSING)).toBe(
      "The order does not say whether it may trade at once."
    )
    expect(reasonFor(["request", "reduceOnly"], MISSING)).toBe(
      "The order does not say whether it may open a position."
    )
    expect(reasonFor(["request", "reason"], "")).toBe(
      "The order does not say why it exists."
    )
    expect(
      reasonFor(["context", "account", "positions", "TEST-2", "cost"], -1)
    ).toBe("The account contains a number that makes no sense.")
    expect(reasonFor(["context", "account", "cash"], 5)).toBe(
      "The cash, the profit and the positions of the account do not add up."
    )
    expect(reasonFor(["context", "orders", 0, "filledQty"], 1_000_000)).toBe(
      "An open order contains something that makes no sense."
    )
    expect(reasonFor(["context", "sentTimes", 0], NaN)).toBe(
      "The times of the last orders make no sense."
    )
    expect(reasonFor(["context", "spec", "bands"], MISSING)).toBe(
      "What is known about the market makes no sense."
    )
    expect(reasonFor(["context", "spec", "result"], "yes")).toBe(
      "The market is not open."
    )
    // A result that was never booked is not a result. It is a hole in the books.
    expect(reasonFor(["context", "account", "results", "TEST-1"], "yes")).toBe(
      "The account contains a number that makes no sense."
    )
    expect(reasonFor(["request"], null)).toBe(
      "The order or the account could not be read."
    )
  })

  it("is a no when reading it fails in a way nobody thought of", () => {
    const [good] = cases
    if (!good) throw new Error("There is no case.")
    const trap = Object.defineProperty({ ...good.request }, "price", {
      get(): number {
        throw new Error("This number cannot be read.")
      },
    })
    expect(checkOrder(trap, good.context)).toEqual({
      ok: false,
      reason: "The order or the account could not be read.",
      forMoney: false,
    })
  })
})
