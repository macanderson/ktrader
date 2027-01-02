import type { BookSide, Fill, Order, OrderRequest } from "@ktrader/core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createBudget } from "./budget"
import { upDownOf } from "./coins"
import { KalshiGateway } from "./gateway"
import type { GatewayOptions } from "./gateway"
import { LIVE_HOSTS } from "./hosts"
import { NOON, testClock, windowSpec } from "./testing/markets"
import { MockExchange } from "./testing/mock-exchange"
import type { MockOptions } from "./testing/mock-exchange"

const market = (n: number) => windowSpec(NOON + n * 900_000)
const A = market(0).ticker
/** A second contract that trades at the same time. */
const other = windowSpec(NOON, {
  ticker: "KXBTCD-27JAN0513-T60000",
  eventTicker: "KXBTCD-27JAN0513",
  seriesTicker: "KXBTCD",
  closeTs: NOON + 3_600_000,
})
const B = other.ticker

/** Quick enough for tests. They move the clock ahead, which must not look like silence. */
const TIMING = {
  silenceMs: 1e9,
  retryMs: 10,
  longestRetryMs: 40,
  spacingMs: 5,
  tickMs: 5,
  answerMs: 3_000,
  graceMs: 150,
  unclearMs: 20,
  routineMs: 200,
  stopMs: 2_000,
}

/**
 * For a test that expects an order to be settled when the call about it returns. The call gives up
 * after `graceMs` and says "unknown", and a busy machine can need more than TIMING gives it. It
 * returns as soon as the order is settled, so a passing test loses no time.
 */
const PATIENT = { timing: { ...TIMING, graceMs: 3_000 } }

const CREATE = "POST /portfolio/events/orders"
const CREATE_GROUP = "POST /portfolio/order_groups/create"
const LIST_GROUPS = "GET /portfolio/order_groups"
const TRIP_GROUP = "PUT /portfolio/order_groups"
const DELETE_GROUP = "DELETE /portfolio/order_groups"
const SUBACCOUNTS = "GET /portfolio/subaccounts/balances"

const STOPPED = "Trading was stopped."
const BY_KALSHI =
  "Kalshi stopped the order group: someone tripped it, or too much filled at once."

const running: { stop: () => unknown }[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const item of running.splice(0).reverse()) await item.stop()
})

const eventually = (check: () => void) =>
  vi.waitFor(check, { interval: 5, timeout: 3_000 })
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function openExchange(options: MockOptions = {}) {
  const clock = testClock(NOON + 60_000)
  const exchange = await MockExchange.start({ now: clock.now, ...options })
  running.push(exchange)
  for (const spec of [market(0), other]) {
    exchange.floor.addMarket(spec)
    exchange.floor.setBook(spec.ticker, {
      bid: [
        [4_500, 1_000],
        [4_400, 2_000],
      ],
      ask: [
        [4_700, 500],
        [4_800, 2_000],
      ],
    })
  }
  /** The order groups that the bot of a test has made, as its processes find them in its saved state. */
  const ownGroups = new Set<string>()
  /** One that an earlier process of the same bot made. */
  const earlierGroup = () => {
    const group = exchange.floor.createGroup(3_000)
    ownGroups.add(group.id)
    return group
  }
  return { clock, exchange, ownGroups, earlierGroup }
}

type Setting = Awaited<ReturnType<typeof openExchange>>

/** A gateway of the bot, and everything it reports. */
function connect(
  { clock, exchange, ownGroups }: Setting,
  extra: Partial<GatewayOptions> = {}
) {
  const gateway = new KalshiGateway({
    mode: "demo",
    credentials: exchange.credentials,
    hosts: exchange.hosts,
    shard: 2,
    now: clock.now,
    timing: TIMING,
    ownGroups,
    ...extra,
  })
  running.push(gateway)
  const fills: Fill[] = []
  const orders: Order[] = []
  const halts: string[] = []
  gateway.onFill((fill) => fills.push(fill))
  gateway.onOrder((order) => orders.push(order))
  gateway.onHalt((why) => halts.push(why))
  const latest = (clientId: string) =>
    orders.findLast((order) => order.clientId === clientId)
  return { gateway, fills, orders, halts, latest }
}

async function setUp(
  options: MockOptions = {},
  extra: Partial<GatewayOptions> = {}
) {
  const setting = await openExchange(options)
  const { clock, exchange } = setting
  if (extra.subaccount)
    exchange.floor.openSubaccount(extra.subaccount, 500_000_000)
  const connected = connect(setting, extra)
  await connected.gateway.start()
  let made = 0
  /** Waits at 45 cents for ten seconds, unless told otherwise. */
  const request = (change: Partial<OrderRequest> = {}): OrderRequest => ({
    clientId: `order-${++made}`,
    ticker: A,
    book: "bid",
    price: 4_500,
    qty: 500,
    tif: "gtc",
    postOnly: true,
    reduceOnly: false,
    expiresTs: inSeconds(clock.now(), 10),
    reason: "test",
    ...change,
  })
  /** Takes what is offered. */
  const entry = (qty: number, change: Partial<OrderRequest> = {}) =>
    request({ price: 4_800, postOnly: false, qty, ...change })
  /** Closes what is held. */
  const exit = (qty: number, change: Partial<OrderRequest> = {}) =>
    request({
      book: "ask",
      price: 4_400,
      qty,
      tif: "ioc",
      postOnly: false,
      reduceOnly: true,
      expiresTs: null,
      ...change,
    })
  const created = () =>
    exchange.requests.filter(({ call }) => call === CREATE).length
  return { ...setting, ...connected, request, entry, exit, created }
}

/** Checks something again and again for as long as the clock is before `end`. */
async function whileBefore(
  end: number,
  now: () => number,
  check: () => void
): Promise<void> {
  while (now() < end) {
    check()
    await later(5)
  }
}

/** Waits until the gateway has compared the fills of a market with the position twice more. */
async function comparedAgain({ requests }: MockExchange): Promise<void> {
  const from = requests.length
  const positions = () =>
    requests
      .slice(from)
      .filter(({ call }) => call === "GET /portfolio/positions")
  await eventually(() => {
    expect(positions().length).toBeGreaterThan(2)
  })
}

const untripped = ({ floor }: MockExchange) =>
  [...floor.groups.values()].filter(({ tripped }) => !tripped)

const inSeconds = (now: number, seconds: number): number =>
  Math.floor(now / 1_000 + seconds) * 1_000

/** An order placed by hand, on Kalshi's own page. */
const byHand = (
  exchange: MockExchange,
  change: {
    ticker?: string
    book?: BookSide
    price?: number
    qty?: number
    clientId?: string
    selfTrade?: "taker" | "maker"
  } = {}
) =>
  exchange.floor.place({
    clientId: "",
    ticker: A,
    book: "bid",
    price: 4_300,
    qty: 100,
    tif: "gtc",
    postOnly: false,
    reduceOnly: false,
    expiresTs: null,
    groupId: null,
    ...change,
  })

describe("real money", () => {
  const make = async (extra: Partial<GatewayOptions>) => {
    const { exchange } = await openExchange()
    const { credentials, hosts } = exchange
    return new KalshiGateway({
      mode: "demo",
      credentials,
      hosts,
      shard: 2,
      ...extra,
    })
  }

  it("needs exactly allowLive: true", async () => {
    await expect(make({ mode: "live" })).rejects.toThrow("not allowed")
    await expect(make({ mode: "live", allowLive: false })).rejects.toThrow()
    const truthy = "true" as unknown as boolean
    await expect(make({ mode: "live", allowLive: truthy })).rejects.toThrow()
    expect((await make({ mode: "live", allowLive: true })).mode).toBe("live")
    expect((await make({ mode: "demo", allowLive: true })).mode).toBe("demo")
  })

  it("can bring cash here with real money in the main account only", async () => {
    const live = { mode: "live", allowLive: true } as const
    expect((await make(live)).cashMover).toBeDefined()
    expect((await make({ ...live, subaccount: 0 })).cashMover).toBeDefined()
    expect((await make({ ...live, subaccount: 3 })).cashMover).toBeUndefined()
    expect((await make({ mode: "demo" })).cashMover).toBeUndefined()
  })

  it("accepts no mode it does not know", async () => {
    const mode = "paper" as "demo"
    await expect(make({ mode })).rejects.toThrow('called "paper"')
    await expect(make({ mode, hosts: undefined })).rejects.toThrow("paper")
  })

  it("sends orders to Kalshi or to this computer, nowhere else", async () => {
    const { hosts } = (await openExchange()).exchange
    for (const change of [
      { read: "https://example.com/trade-api/v2" },
      { write: "https://external-api.kalshi.com/trade-api/v2" },
      { socket: "wss://127.0.0.1.example.com/trade-api/ws/v2" },
    ])
      await expect(make({ hosts: { ...hosts, ...change } })).rejects.toThrow(
        "nowhere else"
      )
  })

  it("keeps the practice exchange and the real one apart", async () => {
    const asked: string[] = []
    vi.stubGlobal("fetch", (url: URL) => {
      asked.push(url.host)
      return Promise.resolve(Response.json({ balance_dollars: "12.3400" }))
    })
    const demo = await make({ hosts: undefined })
    const live = await make({ mode: "live", allowLive: true, hosts: undefined })
    expect(await demo.balance()).toBe(12_340_000)
    expect(await live.balance()).toBe(12_340_000)
    expect(asked).toEqual([
      "external-api-read.demo.kalshi.co",
      "external-api-read.kalshi.com",
    ])
  })

  it("stays locked when the addresses change after the check", async () => {
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    const hosts = { ...(await openExchange()).exchange.hosts }
    const gateway = await make({ hosts })
    Object.assign(hosts, LIVE_HOSTS)
    await expect(gateway.start()).rejects.toThrow("not allowed")
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe("starting", () => {
  it("cancels what the last run left waiting and nothing placed by hand", async () => {
    const setting = await openExchange()
    const { floor } = setting.exchange
    const old = setting.earlierGroup()
    const place = (groupId: string | null, clientId: string) =>
      floor.place({
        clientId,
        ticker: A,
        book: "bid",
        price: 4_300,
        qty: 100,
        tif: "gtc",
        postOnly: true,
        reduceOnly: false,
        expiresTs: null,
        groupId,
      })
    const leftover = place(old.id, "last run")
    const hand = byHand(setting.exchange)
    const { gateway } = connect(setting, { groupLimit: 40 })
    expect(gateway.halted).toBe("The gateway is not running.")
    await gateway.start()

    expect(gateway.halted).toBeNull()
    expect(floor.resting().map(({ orderId }) => orderId)).toEqual([
      hand.orderId,
    ])
    expect(leftover.status).toBe("canceled")
    const groups = [...floor.groups.values()]
    expect(groups.map(({ limit, tripped }) => [limit, tripped])).toEqual([
      [4_000, false],
    ])
    expect(groups[0]?.id).not.toBe(old.id)
  })

  it("never touches an order group that this bot did not make, nor the orders in it", async () => {
    const setting = await openExchange()
    const { floor } = setting.exchange
    const open = floor.createGroup(3_000)
    const tripped = floor.createGroup(3_000)
    floor.trip(tripped.id)
    const theirs = floor.place({
      clientId: "another tool",
      ticker: A,
      book: "bid",
      price: 4_300,
      qty: 100,
      tif: "gtc",
      postOnly: true,
      reduceOnly: false,
      expiresTs: null,
      groupId: open.id,
    })
    const isUntouched = () => {
      expect(theirs.status).toBe("resting")
      expect(floor.groups.get(open.id)?.tripped).toBe(false)
      expect(floor.groups.has(tripped.id)).toBe(true)
    }
    const { gateway } = connect(setting)
    await gateway.start()
    // Another tool's stop is not ours.
    expect(gateway.halted).toBeNull()
    isUntouched()
    await gateway.halt()
    isUntouched()
    await gateway.resume()
    isUntouched()
    await gateway.halt()
    // A stop without a start leaves its own mark, and the next one takes that away.
    await connect(setting).gateway.halt()
    isUntouched()
  })

  it("tells which groups are its own, so that the next process clears them away", async () => {
    const setting = await openExchange()
    const { floor } = setting.exchange
    const { ownGroups } = setting
    await connect(setting).gateway.start()
    const [first = ""] = floor.groups.keys()
    expect([...ownGroups]).toEqual([first])
    const next = connect(setting, { ownGroups: new Set(ownGroups) })
    await next.gateway.start()
    expect(floor.groups.has(first)).toBe(false)
    expect(floor.groups.size).toBe(1)
  })

  it("recognizes the group of a bot that did not save it by the orders in it, also after a stop", async () => {
    const setting = await setUp()
    const { gateway, exchange, request } = setting
    const { floor } = exchange
    const [old = ""] = floor.groups.keys()
    const theirs = floor.createGroup(3_000)
    const order = await gateway.place(request())
    gateway.stop()
    const next = connect(setting, { ownGroups: new Set() }).gateway
    await next.start([order])
    expect(next.halted).toBeNull()
    expect(floor.resting()).toEqual([])
    expect(floor.groups.has(old)).toBe(false)
    expect(floor.groups.get(theirs.id)?.tripped).toBe(false)

    const waiting = await next.place(request())
    await next.halt()
    next.stop()
    const last = connect(setting, { ownGroups: new Set() }).gateway
    await last.start([waiting])
    expect(last.halted).toBe(STOPPED)
    expect(floor.groups.get(theirs.id)?.tripped).toBe(false)
  })

  it("leaves the order groups of Kalshi's other exchanges alone", async () => {
    const setting = await openExchange()
    const { floor } = setting.exchange
    const elsewhere = floor.createGroup(3_000, 0)
    setting.ownGroups.add(elsewhere.id)
    floor.trip(elsewhere.id)
    const { gateway } = connect(setting)
    await gateway.start()
    expect(gateway.halted).toBeNull()
    await gateway.halt()
    await gateway.resume()
    expect(floor.groups.has(elsewhere.id)).toBe(true)
  })

  it.each([
    { subaccount: undefined, named: "0" },
    { subaccount: 3, named: "3" },
  ])("names the exchange and subaccount $named every time", async (one) => {
    const { gateway, exchange, request } = await setUp(
      {},
      { subaccount: one.subaccount }
    )
    const order = await gateway.place(request())
    await gateway.renew(order, order.expiresTs ?? 0)
    await gateway.cancel(order)
    await gateway.positions()
    await gateway.openOrders()
    await gateway.balance()
    await gateway.halt()
    // The question which subaccounts the key may use is about all of them.
    const own = exchange.requests.filter(
      ({ call }) => call.includes("/portfolio/") && call !== SUBACCOUNTS
    )
    expect(own.length).toBeGreaterThan(8)
    for (const { call, query, body } of own) {
      const said = { ...query, ...body }
      expect(String(said.subaccount), call).toBe(one.named)
      // Order groups are listed for all exchanges at once.
      if (call !== "GET /portfolio/order_groups")
        expect(String(said.exchange_index), call).toBe("2")
    }
  })

  it("fails at once when the key may not see our own orders", async () => {
    const setting = await openExchange({ notAllowed: ["fill"] })
    const { gateway } = connect(setting)
    await expect(gateway.start()).rejects.toThrow("Error 9")
    expect(gateway.halted).toBe("The gateway is not running.")
    // It has let go of everything, so that it can be tried again.
    await expect(gateway.start()).rejects.toThrow("Error 9")
  })

  it("fails at once when Kalshi refuses the key", async () => {
    const setting = await openExchange()
    const strange = (await openExchange()).exchange.credentials
    const { gateway } = connect(setting, { credentials: strange })
    await expect(gateway.start()).rejects.toThrow("401")

    setting.exchange.refuse = 401
    const second = connect(setting, { timing: { ...TIMING, refusedMs: 10 } })
    await expect(second.gateway.start()).rejects.toThrow("refused the API key")
  })

  it("stays stopped after a stop until someone lifts it", async () => {
    const setting = await openExchange()
    const { floor } = setting.exchange
    const stopped = setting.earlierGroup()
    floor.trip(stopped.id)
    const { gateway } = connect(setting)
    await gateway.start()
    expect(gateway.halted).toBe("Trading was stopped.")
    // A crash now must not make it forget.
    expect([...floor.groups.keys()]).toEqual([stopped.id])

    await gateway.resume()
    expect(gateway.halted).toBeNull()
    expect(floor.groups.has(stopped.id)).toBe(false)
    expect(floor.groups.size).toBe(1)
  })

  it("notices a stop from another process that comes while it starts", async () => {
    const setting = await openExchange()
    const { exchange } = setting
    setting.earlierGroup()
    const create = "POST /portfolio/order_groups/create"
    exchange.trouble(create, { kind: "request slow", ms: 200 })
    const { gateway } = connect(setting)
    const starting = gateway.start()
    await later(50)
    await connect(setting).gateway.halt()
    await starting
    await eventually(() => {
      expect(gateway.halted).toContain("stopped")
    })
    // And it still knows after a crash.
    const next = connect(setting).gateway
    await next.start()
    expect(next.halted).toBe("Trading was stopped.")
  })

  it("waits for newer lists when Kalshi does not say what time it is", async () => {
    const setting = await openExchange()
    setting.exchange.saysWhen = false
    const { gateway } = connect(setting)
    let isUp = false
    const starting = gateway.start().then(() => {
      isUp = true
    })
    await later(150)
    // The clocks may differ by five seconds.
    expect(isUp).toBe(false)
    setting.clock.jump(5_000)
    await starting
  })

  it("starts once at a time", async () => {
    const setting = await openExchange()
    const { gateway } = connect(setting)
    const starting = gateway.start()
    await expect(gateway.start()).rejects.toThrow("running already")
    await starting
    expect(setting.exchange.floor.groups.size).toBe(1)
  })

  it("leaves nothing running when it is broken off and tried again at once", async () => {
    const setting = await openExchange()
    const { gateway } = connect(setting)
    const starting = gateway.start()
    gateway.stop()
    await Promise.all([
      expect(starting).rejects.toThrow("stopped while it started"),
      gateway.start(),
    ])
    // Breaking off a start is no stop of trading.
    expect(gateway.halted).toBeNull()
    gateway.stop()
    await later(50)
    const { requests } = setting.exchange
    const asked = requests.length
    await later(TIMING.routineMs * 2)
    expect(requests).toHaveLength(asked)
  })
})

describe("a stop while it starts", () => {
  /** Every step of a start at which a stop can come, in their order. */
  const MOMENTS = [
    ["before its group exists", CREATE_GROUP, "request"],
    ["before it knows its group", CREATE_GROUP, "answer"],
    ["before the groups are read", LIST_GROUPS, "request"],
    ["after the groups were read", LIST_GROUPS, "answer"],
    ["once it listens", "GET /exchange/user_data_timestamp", "answer"],
  ] as const

  /** A gateway whose start waits at one of these moments. */
  async function startUpTo(call: string, what: "request" | "answer") {
    const setting = await openExchange()
    const { exchange } = setting
    const connected = connect(setting)
    const { arrived, release } = exchange.hold(call, what)
    const starting = connected.gateway.start()
    await arrived
    if (call.startsWith("GET /exchange"))
      await eventually(() => {
        expect(JSON.stringify(exchange.commands)).toContain(
          "order_group_updates"
        )
      })
    return { ...setting, ...connected, setting, starting, release }
  }

  it.each(MOMENTS)("is noticed %s", async (_, call, what) => {
    const { gateway, exchange, halts, setting, starting, release } =
      await startUpTo(call, what)
    await gateway.halt()
    release()
    await starting
    expect(gateway.halted).toBe(STOPPED)
    // Whoever calls it knows about it.
    expect(halts).toEqual([])
    expect(untripped(exchange)).toEqual([])

    // It still knows after a crash.
    const next = connect(setting).gateway
    await next.start()
    expect(next.halted).toBe(STOPPED)
    next.stop()

    await gateway.resume()
    expect(gateway.halted).toBeNull()
    expect(untripped(exchange)).toHaveLength(1)
  })

  it.each([
    [...MOMENTS[0], STOPPED],
    [...MOMENTS[1], STOPPED],
    [...MOMENTS[2], STOPPED],
    [...MOMENTS[3], BY_KALSHI],
    [...MOMENTS[4], BY_KALSHI],
  ] as const)(
    "is noticed %s when it comes from another process",
    async (_, call, what, why) => {
      const { gateway, exchange, halts, setting, starting, release } =
        await startUpTo(call, what)
      await connect(setting).gateway.halt()
      release()
      await starting
      expect(gateway.halted).toBe(why)
      expect(halts).toEqual(why === BY_KALSHI ? [why] : [])
      expect(untripped(exchange)).toEqual([])

      // It still knows after a crash.
      gateway.stop()
      const next = connect(setting).gateway
      await next.start()
      expect(next.halted).toBe(STOPPED)
    }
  )

  it("is noticed when the start deletes the other process's group before that one is tripped", async () => {
    const setting = await openExchange()
    const { exchange } = setting
    const trip = exchange.hold(TRIP_GROUP, "request")
    const stopping = connect(setting).gateway.halt()
    await trip.arrived
    const [marker = ""] = exchange.floor.groups.keys()
    const { gateway, halts } = connect(setting)
    await gateway.start()
    expect(exchange.floor.groups.has(marker)).toBe(false)
    trip.release()
    await stopping
    await eventually(() => {
      expect(gateway.halted).toBe(BY_KALSHI)
    })
    expect(halts).toEqual([BY_KALSHI])
    // The start's own group, and the one that the stop made again.
    const groups = [...exchange.floor.groups.values()]
    expect(groups.map(({ tripped }) => tripped)).toEqual([true, true])
  })

  it("is noticed when the start deletes the other process's group after that one was tripped", async () => {
    const setting = await openExchange()
    const { exchange } = setting
    const trip = exchange.hold(TRIP_GROUP, "request")
    const stopping = connect(setting).gateway.halt()
    await trip.arrived
    const [marker = ""] = exchange.floor.groups.keys()
    // The start has read by now that the group is open.
    const removal = exchange.hold(DELETE_GROUP, "request")
    const { gateway } = connect(setting)
    const starting = gateway.start()
    await removal.arrived
    trip.release()
    await stopping
    removal.release()
    await starting
    expect(gateway.halted).toBe(BY_KALSHI)
    expect(exchange.floor.groups.has(marker)).toBe(false)
    // The start's own group is what tells the next one.
    expect(exchange.floor.groups.size).toBe(1)
    expect(untripped(exchange)).toEqual([])
  })

  it("counts as well when it came before the start and Kalshi had nothing to stop", async () => {
    const setting = await openExchange()
    const { gateway } = connect(setting)
    await gateway.halt()
    // So that other processes know as well.
    const groups = [...setting.exchange.floor.groups.values()]
    expect(groups.map(({ tripped }) => tripped)).toEqual([true])
    await gateway.start()
    expect(gateway.halted).toBe(STOPPED)
    expect(untripped(setting.exchange)).toEqual([])
    await gateway.resume()
    expect(gateway.halted).toBeNull()
  })

  it("outlasts a start that fails", async () => {
    const setting = await openExchange()
    const { exchange } = setting
    exchange.trouble(CREATE_GROUP, {
      kind: "refused",
      status: 400,
      code: "invalid_parameters",
    })
    const { gateway } = connect(setting)
    const starting = gateway.start()
    const stopping = gateway.halt()
    await expect(starting).rejects.toThrow("invalid parameters")
    await stopping
    expect(gateway.halted).toBe("The gateway is not running.")
    await gateway.start()
    expect(gateway.halted).toBe(STOPPED)
  })

  it("is not hidden by an earlier start that was broken off", async () => {
    const { gateway, exchange, setting, starting, release } = await startUpTo(
      LIST_GROUPS,
      "request"
    )
    gateway.stop()
    await gateway.start()
    expect(gateway.halted).toBeNull()
    // Only the lists can tell, and the old start reads them too.
    exchange.muted.add("order_group_updates")
    await connect(setting).gateway.halt()
    release()
    await expect(starting).rejects.toThrow("stopped while it started")
    await eventually(() => {
      expect(gateway.halted).toBe(BY_KALSHI)
    })
  })
})

describe("placing", () => {
  it("says exactly this for an order that waits", async () => {
    const { gateway, exchange, request } = await setUp()
    const asked = request({ clientId: "one", price: 4_510, qty: 250 })
    const order = await gateway.place({ ...asked, price: 4_500 })
    const [group] = exchange.floor.groups.keys()
    const sent = exchange.requests.find(({ call }) => call === CREATE)
    expect(sent?.body).toEqual({
      ticker: A,
      client_order_id: "one",
      side: "bid",
      count: "2.50",
      price: "0.4500",
      time_in_force: "good_till_canceled",
      expiration_time: (asked.expiresTs ?? 0) / 1_000,
      self_trade_prevention_type: "taker_at_cross",
      post_only: true,
      reduce_only: false,
      cancel_order_on_pause: true,
      order_group_id: group,
      subaccount: 0,
      exchange_index: 2,
    })
    const [there] = exchange.floor.resting()
    expect(order).toMatchObject({
      status: "resting",
      orderId: there?.orderId,
      filledQty: 0,
      avgPrice: null,
      error: null,
    })
  })

  it("reports the fills before the order that contains them", async () => {
    const { gateway, exchange, clock, entry, exit } = await setUp()
    const news: string[] = []
    gateway.onFill(({ qty, price, maker }) =>
      news.push(`fill ${qty} at ${price}${maker ? " as maker" : ""}`)
    )
    gateway.onOrder(({ status, filledQty }) =>
      news.push(`${status} ${filledQty}`)
    )
    const bought = await gateway.place(entry(800))
    expect(bought).toMatchObject({ status: "filled", filledQty: 800 })
    // 5 at 47 cents and 3 at 48.
    expect(bought.avgPrice).toBe((500 * 4_700 + 300 * 4_800) / 800)
    expect(news.filter((item) => item.startsWith("fill "))).toEqual([
      "fill 500 at 4700",
      "fill 300 at 4800",
    ])
    expect(news.at(-1)).toBe("filled 800")
    // Until all of it is in, the order must not look finished.
    expect(news.indexOf("filled 800")).toBe(news.length - 1)

    const [held] = await gateway.positions()
    expect(held).toMatchObject({ ticker: A, qty: 800, fees: bought.fees })
    expect(held?.cost).toBe(500 * 4_700 + 300 * 4_800)
    const spent = 1_000_000_000 - exchange.floor.cash
    expect(bought.fees).toBeGreaterThan(0)
    expect(spent).toBe((held?.cost ?? 0) + bought.fees)
    // Kalshi shows money down to a hundredth of a cent.
    const left = Math.floor((1_000_000_000 - spent) / 100) * 100
    expect(await gateway.balance()).toBe(left)

    clock.jump(1_000)
    const sold = await gateway.place(exit(800))
    expect(sold).toMatchObject({ status: "filled", filledQty: 800 })
    expect(await gateway.positions()).toEqual([])
  })

  it("shows what is left of an order that closes more than is held", async () => {
    const { gateway, entry, exit } = await setUp()
    await gateway.place(entry(300))
    const sold = await gateway.place(exit(1_000))
    expect(sold).toMatchObject({ status: "canceled", filledQty: 300 })
    expect(await gateway.positions()).toEqual([])
  })

  it("passes on Kalshi's reason and goes on", async () => {
    const { gateway, request, halts } = await setUp()
    const crossing = await gateway.place(request({ price: 4_800 }))
    expect(crossing).toMatchObject({ status: "rejected", orderId: null })
    expect(crossing.error).toContain("post only cross")
    expect((await gateway.place(request())).status).toBe("resting")
    expect(halts).toEqual([])
  })

  it("never sends what could outlive us or makes no sense", async () => {
    const { gateway, clock, request, exit, created } = await setUp()
    const now = clock.now()
    const wrong: [Partial<OrderRequest>, string][] = [
      [{ expiresTs: null }, "needs an expiry"],
      [{ expiresTs: inSeconds(now, 10) + 1 }, "whole seconds"],
      [{ expiresTs: inSeconds(now, 10) / 1_000 }, "whole seconds"],
      [{ expiresTs: inSeconds(now, 0) }, "already expired"],
      [{ expiresTs: inSeconds(now, 13) }, "may wait 10 seconds"],
      [{ tif: "ioc", postOnly: false, expiresTs: null }, "needs an expiry"],
      [{ reduceOnly: true }, "limited to closing"],
      [{ clientId: "" }, "no usable id"],
      [{ clientId: "with space" }, "no usable id"],
      [{ qty: 0 }, "no valid size"],
      [{ qty: 1.5 }, "no valid size"],
      [{ qty: Number.NaN }, "no valid size"],
      [{ price: 0 }, "no valid price"],
      [{ price: 10_000 }, "no valid price"],
      [{ price: 45.5 }, "no valid price"],
    ]
    for (const [change, reason] of wrong) {
      const order = await gateway.place(request(change))
      expect(order.status, reason).toBe("rejected")
      expect(order.error).toContain(reason)
    }
    const waiting = await gateway.place(exit(100, { postOnly: true }))
    expect(waiting.error).toContain("neither wait nor expire")
    const late = await gateway.place(exit(100, { expiresTs: now }))
    expect(late.error).toContain("neither wait nor expire")
    expect(created()).toBe(0)
  })

  it("sends an id once, however often it is asked for", async () => {
    const { gateway, exchange, request, created } = await setUp()
    exchange.trouble(CREATE, { kind: "answer late", ms: 50 })
    const asked = request()
    const [first, second] = await Promise.all([
      gateway.place(asked),
      gateway.place({ ...asked }),
    ])
    expect(second).toBe(first)
    expect((await gateway.place(asked)).orderId).toBe(first.orderId)
    expect(created()).toBe(1)
  })

  it("forgets orders an hour after their end", async () => {
    const { gateway, clock, request } = await setUp()
    const order = await gateway.place(request())
    await gateway.cancel(order)
    clock.jump(59 * 60_000)
    await later(30)
    expect((await gateway.renew(order, 0)).status).toBe("canceled")
    clock.jump(61_000)
    await later(30)
    await expect(gateway.renew(order, 0)).rejects.toThrow("no order")
  })

  it("lets one order at a time out to a market", async () => {
    const timing = { ...TIMING, graceMs: 2_000 }
    const { gateway, exchange, request, latest } = await setUp({}, { timing })
    exchange.trouble(CREATE, { kind: "answer late", ms: 300 })
    // Its news is slower still, so that only the answer frees the market.
    exchange.muted.add("user_orders")
    const statuses: (string | undefined)[] = []
    const first = request()
    const answered = gateway.place(first)
    const second = gateway.place(request()).then((order) => {
      statuses.push(latest(first.clientId)?.status)
      return order
    })
    const elsewhere = await gateway.place(request({ ticker: B }))
    expect(elsewhere.status).toBe("resting")
    expect(gateway.reachOf(elsewhere.clientId)).toBe("answered")
    expect(gateway.exchangeTsOf(elsewhere.clientId)).toBeGreaterThanOrEqual(
      elsewhere.createdTs
    )
    expect(latest(first.clientId)).toBeUndefined()
    expect((await answered).status).toBe("resting")
    expect((await second).status).toBe("resting")
    expect(statuses).toEqual(["resting"])
  })

  it("does nothing before the start and after the end", async () => {
    const setting = await openExchange()
    const { gateway } = connect(setting)
    const ask = (clientId: string): Promise<Order> =>
      gateway.place({
        clientId,
        ticker: A,
        book: "ask",
        price: 4_400,
        qty: 100,
        tif: "ioc",
        postOnly: false,
        reduceOnly: true,
        expiresTs: null,
        reason: "test",
      })
    expect((await ask("early")).error).toBe("The gateway is not running.")
    await gateway.start()
    gateway.stop()
    expect((await ask("late")).error).toBe("The gateway is not running.")
    await expect(gateway.resume()).rejects.toThrow("not running")
  })
})

describe("the place in the line", () => {
  const QUEUE = "GET /portfolio/orders/"
  const asked = ({ requests }: MockExchange) =>
    requests.filter(({ call }) => call.endsWith("/queue_position")).length

  it("is what Kalshi says, in its own words, also of an order that is over", async () => {
    const { gateway, request } = await setUp()
    const order = await gateway.place(request())
    const position = {
      ...{ position: "10.00", error: null },
      ...{ reach: "answered", isLimited: false },
    }
    expect(await gateway.queuePositionOf(order.orderId ?? "")).toEqual(position)
    await gateway.cancel(order)
    expect(await gateway.queuePositionOf(order.orderId ?? "")).toEqual(position)
  })

  it("is null with a reason when Kalshi has none, and never a zero", async () => {
    const { gateway, exchange, request } = await setUp()
    const missing = async () => {
      const { orderId } = await gateway.place(request({ postOnly: true }))
      return gateway.queuePositionOf(orderId ?? "")
    }
    expect(await gateway.queuePositionOf("unknown")).toEqual({
      position: null,
      error: "404 not_found",
      reach: "answered",
      isLimited: false,
    })
    exchange.trouble(QUEUE, { kind: "answer wrong", status: 200, body: {} })
    expect(await missing()).toMatchObject({
      position: null,
      error: "The answer has no queue position.",
    })
    exchange.trouble(QUEUE, { kind: "request lost" })
    expect(await missing()).toMatchObject({
      position: null,
      error: "The connection to Kalshi failed.",
      reach: "sent",
    })
    exchange.trouble(QUEUE, { kind: "refused", status: 429, code: "too_many" })
    expect(await missing()).toEqual({
      position: null,
      error: "429 too_many",
      reach: "answered",
      isLimited: true,
    })
    // From then on the next ones stay back until the budget has filled up again.
    expect((await missing()).error).toBe("Not asked: the rate limit is near.")
  })

  it("is not asked for while the reads of trading need the rate limit, and is asked once at most", async () => {
    const budget = createBudget({ capacity: 155, perSecond: 1 })
    const { gateway, exchange, request } = await setUp({}, { budget })
    const { orderId } = await gateway.place(request())
    const before = asked(exchange)
    expect(await gateway.queuePositionOf(orderId ?? "")).toEqual({
      position: null,
      error: "Not asked: the rate limit is near.",
      reach: "kept",
      isLimited: true,
    })
    expect(asked(exchange)).toBe(before)
  })
})

describe("a lost answer", () => {
  it("is made up for by the socket", async () => {
    const { gateway, exchange, request, entry, created, clock } = await setUp()
    exchange.trouble(CREATE, { kind: "answer lost" }, 2)
    const waiting = await gateway.place(request())
    expect(waiting).toMatchObject({ status: "resting", error: null })
    expect(waiting.orderId).not.toBeNull()
    const bought = await gateway.place(entry(200, { ticker: B }))
    expect(bought).toMatchObject({ status: "filled", filledQty: 200 })
    expect(created()).toBe(2)
    // The stream says when Kalshi took them in, too.
    for (const order of [waiting, bought]) {
      const takenTs = gateway.exchangeTsOf(order.clientId) ?? 0
      expect(takenTs).toBeGreaterThanOrEqual(order.createdTs)
      expect(takenTs).toBeLessThanOrEqual(clock.now())
    }
  })

  it("is made up for by the lists when the socket says nothing either", async () => {
    const { gateway, exchange, entry, fills, latest } = await setUp()
    exchange.muted.add("user_orders").add("fill")
    exchange.trouble(CREATE, { kind: "answer lost" })
    const order = await gateway.place(entry(800))
    await eventually(() => {
      expect(latest(order.clientId)).toMatchObject({
        status: "filled",
        filledQty: 800,
      })
    })
    expect(fills.map(({ qty }) => qty).sort()).toEqual([300, 500])
    expect(fills.every(({ clientId }) => clientId === order.clientId)).toBe(
      true
    )
  })

  it.each([408, 500, 502, 503, 504])(
    "can also be a %i, although the order was accepted",
    async (status) => {
      const { gateway, exchange, request, created, latest } = await setUp()
      exchange.trouble(CREATE, { kind: "answer wrong", status })
      const order = await gateway.place(request())
      await eventually(() => {
        expect(latest(order.clientId)?.status).toBe("resting")
      })
      expect(created()).toBe(1)
      expect(exchange.floor.resting()).toHaveLength(1)
    }
  )

  it("holds up the market until the order's fate is certain", async () => {
    const { gateway, exchange, clock, request, exit, entry, latest, halts } =
      await setUp()
    await gateway.place(entry(300))
    exchange.trouble(CREATE, { kind: "request lost" })
    const lost = await gateway.place(request())
    expect(lost).toMatchObject({ status: "unknown", orderId: null })

    const next = await gateway.place(request())
    expect(next.status).toBe("rejected")
    expect(next.error).toContain("not known yet what became")
    // What measures the delays has to tell these apart from what Kalshi answered.
    expect(gateway.reachOf(lost.clientId)).toBe("sent")
    expect(gateway.reachOf(next.clientId)).toBe("kept")
    for (const { clientId } of [lost, next])
      expect(gateway.exchangeTsOf(clientId)).toBeNull()
    const elsewhere = await gateway.place(request({ ticker: B }))
    expect(elsewhere.status).toBe("resting")
    // Getting out has to stay possible.
    expect((await gateway.place(exit(300))).status).toBe("filled")

    // Ten seconds after its last possible moment, and not before.
    const end = (lost.expiresTs ?? 0) + 10_000
    clock.jump(end - 150 - clock.now())
    await whileBefore(end, clock.now, () => {
      expect(latest(lost.clientId)?.status).toBe("unknown")
    })
    await eventually(() => {
      expect(latest(lost.clientId)).toMatchObject({
        status: "rejected",
        filledQty: 0,
        error: "Kalshi never answered, and the order never turned up.",
      })
    })
    // Written off, and still without a word of Kalshi's.
    expect(gateway.reachOf(lost.clientId)).toBe("sent")
    expect((await gateway.place(request())).status).toBe("resting")
    expect(halts).toEqual([])
  })

  it("is looked up as well when the request could not even be made", async () => {
    const { gateway, clock, request, latest, created } = await setUp()
    // The key does not sign, once.
    const { portfolio } = gateway as unknown as {
      portfolio: { create: () => Promise<never> }
    }
    vi.spyOn(portfolio, "create").mockRejectedValueOnce(
      new Error("The key could not sign.")
    )
    const lost = request()
    await expect(gateway.place(lost)).rejects.toThrow("The key could not sign.")
    expect(created()).toBe(0)
    expect(latest(lost.clientId)).toMatchObject({ status: "unknown" })

    // Its market waits like that of any order without an answer, and not for good.
    const next = await gateway.place(request())
    expect(next.error).toContain("not known yet what became")
    clock.jump((lost.expiresTs ?? 0) + 10_001 - clock.now())
    await eventually(() => {
      expect(latest(lost.clientId)).toMatchObject({
        status: "rejected",
        filledQty: 0,
        error: "Kalshi never answered, and the order never turned up.",
      })
    })
    expect((await gateway.place(request())).status).toBe("resting")
  })

  it("needs two lists of different ages, not the same one twice", async () => {
    const { gateway, exchange, clock, request, latest } = await setUp()
    exchange.trouble(CREATE, { kind: "request lost" })
    const lost = await gateway.place(request())
    const end = (lost.expiresTs ?? 0) + 10_000
    clock.jump(end + 1 - clock.now())
    // Kalshi's records stand still a moment after the wait is over.
    Object.defineProperty(exchange, "lagMs", {
      configurable: true,
      get: () => clock.now() - (end + 1),
    })
    const before = exchange.requests.length
    await later(200)
    expect(exchange.requests.length - before).toBeGreaterThan(6)
    expect(latest(lost.clientId)?.status).toBe("unknown")
    Object.defineProperty(exchange, "lagMs", { value: 0 })
    await eventually(() => {
      expect(latest(lost.clientId)?.status).toBe("rejected")
    })
  })

  it("takes longer to be certain when the socket was away", async () => {
    const { gateway, exchange, clock, request, latest } = await setUp()
    exchange.trouble(CREATE, { kind: "request lost" })
    const lost = await gateway.place(request())
    exchange.disconnect()
    await eventually(() => {
      expect(exchange.connections).toBe(2)
    })
    const end = (lost.expiresTs ?? 0) + 30_000
    clock.jump(end - 200 - clock.now())
    await whileBefore(end, clock.now, () => {
      expect(latest(lost.clientId)?.status).toBe("unknown")
    })
    await eventually(() => {
      expect(latest(lost.clientId)?.status).toBe("rejected")
    })
  })

  it("does not lose an order that arrives late", async () => {
    const { gateway, exchange, request, latest, fills } = await setUp()
    exchange.trouble(CREATE, { kind: "request late", ms: 500 })
    const order = await gateway.place(request())
    expect(order.status).toBe("unknown")
    await eventually(() => {
      expect(latest(order.clientId)?.status).toBe("resting")
    })
    exchange.floor.trade(A, "no", 4_500, 1_200)
    await eventually(() => {
      expect(latest(order.clientId)?.filledQty).toBe(200)
    })
    expect(fills.map(({ qty, maker }) => [qty, maker])).toEqual([[200, true]])
    expect((await gateway.place(request())).status).toBe("resting")
  })

  it("does not matter when the request arrives after the expiry", async () => {
    const { gateway, exchange, clock, request, latest } = await setUp()
    exchange.trouble(CREATE, { kind: "request late", ms: 250 })
    const order = await gateway.place(request())
    clock.jump((order.expiresTs ?? 0) - clock.now() + 1)
    await later(150)
    expect(exchange.floor.resting()).toEqual([])
    clock.jump(10_000)
    await eventually(() => {
      expect(latest(order.clientId)?.status).toBe("rejected")
    })
  })

  it("stops everything when an order turns up that was given up for lost", async () => {
    const setting = await setUp()
    const { gateway, exchange, clock, request, latest, halts } = setting
    // The lists are a minute older than Kalshi admits, and the socket keeps quiet.
    exchange.hiddenLagMs = 60_000
    exchange.muted.add("user_orders").add("fill")
    exchange.trouble(CREATE, { kind: "answer lost" })
    const order = await gateway.place(request())
    expect(order.status).toBe("unknown")
    clock.jump((order.expiresTs ?? 0) - clock.now() + 10_001)
    await eventually(() => {
      expect(latest(order.clientId)?.status).toBe("rejected")
    })
    const waiting = await gateway.place(request({ ticker: B }))
    expect(waiting.status).toBe("resting")
    expect(halts).toEqual([])

    exchange.hiddenLagMs = 0
    await eventually(() => {
      expect(halts).toEqual([
        `An order on ${A} that was turned down or given up for lost exists after all.`,
      ])
    })
    expect(latest(order.clientId)?.status).toBe("canceled")
    expect(gateway.halted).toBe(halts[0])
    await eventually(() => {
      expect(exchange.floor.resting()).toEqual([])
    })
  })

  it("keeps an order in doubt while the position does not add up, and calls the owner in the end", async () => {
    const { gateway, exchange, clock, request, latest, halts } = await setUp()
    // Bought by hand, but the list of fills does not show it.
    byHand(exchange, { price: 4_700, qty: 200 })
    const account = exchange.floor.account.bind(exchange.floor)
    const reads = vi
      .spyOn(exchange.floor, "account")
      .mockImplementation((lagMs) => ({ ...account(lagMs), fills: [] }))
    exchange.trouble(CREATE, { kind: "request lost" })
    const lost = await gateway.place(request())
    const end = lost.expiresTs ?? 0
    clock.jump(end + 60_000 - clock.now())
    await comparedAgain(exchange)
    expect(latest(lost.clientId)?.status).toBe("unknown")
    expect(halts).toEqual([])

    clock.jump(end + 90_000 - clock.now())
    await eventually(() => {
      expect(halts).toEqual([
        `It cannot be found out what became of an order on ${A}.`,
      ])
    })
    expect(gateway.halted).toBe(halts[0])
    // The owner has looked and wants to go on. The market itself stays closed.
    await gateway.resume()
    await comparedAgain(exchange)
    expect(gateway.halted).toBeNull()
    expect((await gateway.place(request())).status).toBe("rejected")
    const elsewhere = await gateway.place(request({ ticker: B }))
    expect(elsewhere.status).toBe("resting")
    // Once the lists are whole again the doubt is over.
    reads.mockRestore()
    await eventually(() => {
      expect(latest(lost.clientId)?.status).toBe("rejected")
    })
    expect(halts).toHaveLength(1)
  })

  it("is made up for by a fill when the lists of orders lack it", async () => {
    const { gateway, exchange, clock, entry, latest, fills, halts } =
      await setUp()
    const account = exchange.floor.account.bind(exchange.floor)
    vi.spyOn(exchange.floor, "account").mockImplementation((lagMs) => {
      const isList = exchange.requests.at(-1)?.call === "GET /portfolio/orders"
      return { ...account(lagMs), ...(isList && { orders: [] }) }
    })
    exchange.muted.add("user_orders").add("fill")
    exchange.trouble(CREATE, { kind: "answer lost" })
    const order = await gateway.place(entry(300))
    expect(order.status).toBe("unknown")
    clock.jump((order.expiresTs ?? 0) + 10_001 - clock.now())
    await eventually(() => {
      expect(latest(order.clientId)).toMatchObject({
        status: "filled",
        filledQty: 300,
      })
    })
    expect(fills.map(({ qty }) => qty)).toEqual([300])
    expect(halts).toEqual([])
  })

  it("is certain after the result, although the position is gone then", async () => {
    const { gateway, exchange, clock, request, latest, halts } = await setUp()
    const { closeTs } = market(0)
    byHand(exchange, { price: 4_700, qty: 200 })
    clock.jump(closeTs - 30_000 - clock.now())
    exchange.trouble(CREATE, { kind: "request lost" })
    const lost = await gateway.place(request())
    exchange.floor.settle(A, "yes")
    clock.jump(closeTs - 5_000 - clock.now())
    await comparedAgain(exchange)
    // The fills still say two contracts, and before the close a missing position explains nothing.
    expect(latest(lost.clientId)?.status).toBe("unknown")
    clock.jump(closeTs + 1 - clock.now())
    await eventually(() => {
      expect(latest(lost.clientId)?.status).toBe("rejected")
    })
    expect(halts).toEqual([])
  })

  it.each([
    ["another coin", "KXETH15M", 900_000],
    // Its ticker alone says when it is over.
    ["a series that is not followed", "KXLTC15M", 900_000],
  ])(
    "is certain after the result of a contract of %s",
    async (_, series, length) => {
      const { gateway, exchange, clock, request, latest, halts } = await setUp()
      const closeTs = NOON + length
      const followed = upDownOf(series)
      expect(followed === null).toBe(series === "KXLTC15M")
      const spec = followed
        ? windowSpec(NOON, {}, followed)
        : windowSpec(NOON, {
            ticker: `${series}-27JAN051215-15`,
            eventTicker: `${series}-27JAN051215`,
            seriesTicker: series,
          })
      const { ticker } = spec
      expect(ticker).toBe(`${series}-27JAN051215-15`)
      exchange.floor.addMarket(spec)
      exchange.floor.setBook(ticker, {
        bid: [[4_500, 1_000]],
        ask: [[4_700, 500]],
      })
      byHand(exchange, { ticker, price: 4_700, qty: 200 })
      clock.jump(closeTs - 30_000 - clock.now())
      exchange.trouble(CREATE, { kind: "request lost" })
      const lost = await gateway.place(request({ ticker }))
      exchange.floor.settle(ticker, "yes")
      clock.jump(closeTs - 5_000 - clock.now())
      await comparedAgain(exchange)
      // The fills still say two contracts, and before the close a missing position explains nothing.
      expect(latest(lost.clientId)?.status).toBe("unknown")
      clock.jump(closeTs + 1 - clock.now())
      await eventually(() => {
        expect(latest(lost.clientId)?.status).toBe("rejected")
      })
      expect(halts).toEqual([])
    }
  )

  it("waits for the signature to run out when an order cannot expire", async () => {
    const { gateway, exchange, clock, entry, exit, latest } = await setUp()
    await gateway.place(entry(300))
    exchange.trouble(CREATE, { kind: "request lost" })
    const sentTs = clock.now()
    const lost = await gateway.place(exit(300))
    expect(lost.status).toBe("unknown")
    // A second one cannot sell more than is there.
    expect((await gateway.place(exit(300))).status).toBe("filled")
    clock.jump(sentTs + 39_800 - clock.now())
    await whileBefore(sentTs + 40_000, clock.now, () => {
      expect(latest(lost.clientId)?.status).toBe("unknown")
    })
    await eventually(() => {
      expect(latest(lost.clientId)?.status).toBe("rejected")
    })
  })
})

describe("stopping", () => {
  it("cancels everything, refuses new orders and still lets positions be closed", async () => {
    const { gateway, exchange, request, entry, exit, latest, halts } =
      await setUp()
    const { floor } = exchange
    await gateway.place(entry(300))
    const first = await gateway.place(request())
    const second = await gateway.place(request({ ticker: B }))
    const hand = byHand(exchange)
    await gateway.halt()

    expect(floor.resting().map(({ orderId }) => orderId)).toEqual([
      hand.orderId,
    ])
    expect([...floor.groups.values()].every(({ tripped }) => tripped)).toBe(
      true
    )
    await eventually(() => {
      expect(latest(first.clientId)?.status).toBe("canceled")
      expect(latest(second.clientId)?.status).toBe("canceled")
    })
    const refused = await gateway.place(request())
    expect(refused).toMatchObject({
      status: "rejected",
      error: "Trading was stopped.",
    })
    const closed = await gateway.place(exit(300))
    expect(closed).toMatchObject({ status: "filled", filledQty: 300 })
    expect(exchange.requests.at(-1)?.body).not.toHaveProperty("order_group_id")
    // Whoever calls it knows about it.
    expect(halts).toEqual([])
    await gateway.halt()
  })

  it("works from another process, which the running one notices", async () => {
    const setting = await setUp()
    const { gateway, exchange, request, latest, halts } = setting
    const order = await gateway.place(request())
    // Another process has the ids from the saved state, and not the same set.
    const ownGroups = new Set(setting.ownGroups)
    const button = connect(setting, { ownGroups })
    await button.gateway.halt()
    expect(exchange.floor.resting()).toEqual([])
    await eventually(() => {
      expect(halts).toHaveLength(1)
      expect(latest(order.clientId)?.status).toBe("canceled")
    })
    expect(halts[0]).toContain("Kalshi stopped the order group")
    expect((await gateway.place(request())).error).toBe(halts[0])
  })

  it("leaves one group behind, however often it is repeated", async () => {
    const setting = await openExchange()
    const { groups } = setting.exchange.floor
    const left = () => [...groups.values()].map(({ tripped }) => tripped)
    for (let i = 0; i < 3; i++) {
      await connect(setting).gateway.halt()
      expect(left()).toEqual([true])
    }
    // Several at the same time may leave one each. The next one clears them away.
    const buttons = [1, 2, 3].map(() => connect(setting).gateway)
    await Promise.all(buttons.map((gateway) => gateway.halt()))
    expect(left().length).toBeGreaterThan(0)
    expect(left()).not.toContain(false)
    await connect(setting).gateway.halt()
    expect(left()).toEqual([true])
  })

  it("makes another group when the answer about the first got lost", async () => {
    const setting = await openExchange()
    setting.exchange.trouble(CREATE_GROUP, { kind: "answer lost" })
    await connect(setting).gateway.halt()
    // Nobody can tell that the first one is ours, so it stays as it is. No order is in it.
    const groups = [...setting.exchange.floor.groups.values()]
    expect(groups.map(({ tripped }) => tripped)).toEqual([false, true])
  })

  it("leaves a group that tells of it although the first try to make one failed", async () => {
    const setting = await setUp()
    const { groups } = setting.exchange.floor
    const [running = ""] = groups.keys()
    setting.exchange.trouble(CREATE_GROUP, {
      kind: "refused",
      status: 503,
      code: "service_unavailable",
    })
    await connect(setting).gateway.halt()
    // The running gateway may take the stop of its own group for its own. This one it cannot.
    const others = [...groups].filter(([id]) => id !== running)
    expect(others.map(([, { tripped }]) => tripped)).toEqual([true])
  })

  it("is not confirmed when Kalshi has no group and makes none", async () => {
    const setting = await openExchange()
    const timing = { ...TIMING, stopMs: 100 }
    const { gateway } = connect(setting, { timing })
    setting.exchange.trouble(
      CREATE_GROUP,
      { kind: "refused", status: 503, code: "service_unavailable" },
      1_000
    )
    await expect(gateway.halt()).rejects.toThrow("not confirmed the stop")
  })

  it("notices a stop although the socket lost the message", async () => {
    const setting = await setUp()
    const { gateway, exchange, halts } = setting
    exchange.muted.add("order_group_updates")
    await connect(setting).gateway.halt()
    await eventually(() => {
      expect(halts).toHaveLength(1)
    })
    expect(gateway.halted).toContain("Kalshi stopped the order group")
  })

  it("gets through when answers and requests get lost", async () => {
    const { gateway, exchange, request } = await setUp()
    await gateway.place(request())
    exchange.trouble("PUT", { kind: "request lost" }, 2)
    exchange.trouble("PUT", { kind: "answer lost" })
    exchange.trouble("GET /portfolio/order_groups", { kind: "answer lost" })
    exchange.trouble("GET /portfolio/orders", {
      kind: "refused",
      status: 503,
      code: "service_unavailable",
    })
    await gateway.halt()
    expect(exchange.floor.resting()).toEqual([])
  })

  it("trips its own group at once, even when nothing can be read", async () => {
    const timing = { ...TIMING, stopMs: 100 }
    const { gateway, exchange, request } = await setUp({}, { timing })
    await gateway.place(request())
    const unavailable = {
      kind: "refused",
      status: 503,
      code: "service_unavailable",
    } as const
    exchange.trouble("GET", unavailable, 1_000)
    await expect(gateway.halt()).rejects.toThrow("not confirmed the stop")
    expect(exchange.floor.resting()).toEqual([])
    expect((await gateway.place(request())).status).toBe("rejected")
  })

  it("says so when Kalshi does not confirm it, and sends nothing more", async () => {
    const timing = { ...TIMING, stopMs: 100 }
    const { gateway, exchange, request, created } = await setUp({}, { timing })
    await gateway.place(request())
    const unavailable = {
      kind: "refused",
      status: 503,
      code: "service_unavailable",
    } as const
    exchange.trouble("PUT", unavailable, 1_000)
    await expect(gateway.halt()).rejects.toThrow("not confirmed the stop")
    expect((await gateway.place(request())).status).toBe("rejected")
    expect(created()).toBe(1)
    expect(exchange.floor.resting()).toEqual([])
  })

  it("has no size of its own unless one is asked for", async () => {
    const { gateway, exchange, entry, halts } = await setUp({
      groupWindowMs: 15_000,
    })
    exchange.floor.setBook(A, { ask: [[4_700, 5_000_000]] })
    for (let order = 0; order < 3; order++)
      expect((await gateway.place(entry(50_000))).status).toBe("filled")
    await later(100)
    expect(halts).toEqual([])
    expect(gateway.halted).toBeNull()
  })

  it("happens by itself when more fills at once than was asked for", async () => {
    const { gateway, exchange, entry, request, halts, latest } = await setUp(
      { groupWindowMs: 15_000 },
      { groupLimit: 30 }
    )
    const waiting = await gateway.place(request({ ticker: B }))
    exchange.floor.setBook(A, { ask: [[4_700, 10_000]] })
    // The limit is 30 contracts.
    expect((await gateway.place(entry(3_000))).status).toBe("filled")
    expect(halts).toEqual([])
    await gateway.place(entry(1))
    await eventually(() => {
      expect(halts).toHaveLength(1)
      expect(latest(waiting.clientId)?.status).toBe("canceled")
    })
    expect((await gateway.place(request())).status).toBe("rejected")
  })

  it("turns away an order that was still on its way", async () => {
    const { gateway, exchange, request, latest, clock } = await setUp()
    exchange.trouble(CREATE, { kind: "request late", ms: 250 })
    const asked = request()
    const placing = gateway.place(asked)
    await later(20)
    await gateway.halt()
    expect((await placing).status).toBe("unknown")
    await later(150)
    expect(exchange.floor.resting()).toEqual([])
    clock.jump(21_000)
    await eventually(() => {
      expect(latest(asked.clientId)?.status).toBe("rejected")
    })
  })

  it("is no news after the end", async () => {
    const { gateway, exchange, halts } = await setUp()
    const list = "GET /portfolio/order_groups"
    const asked = () =>
      exchange.requests.filter(({ call }) => call === list).length
    exchange.muted.add("order_group_updates")
    const [group = ""] = exchange.floor.groups.keys()
    exchange.floor.trip(group)
    exchange.trouble(list, { kind: "answer late", ms: 80 })
    const before = asked()
    await eventually(() => {
      expect(asked()).toBe(before + 1)
    })
    gateway.stop()
    await later(150)
    expect(halts).toEqual([])
    expect(gateway.halted).toBe("The gateway is not running.")
  })

  it("is learned from a refused order when nothing else has told", async () => {
    const { gateway, exchange, request, halts } = await setUp()
    exchange.muted.add("order_group_updates")
    const [group = ""] = exchange.floor.groups.keys()
    exchange.floor.deleteGroup(group)
    const order = await gateway.place(request())
    expect(order.error).toContain("order group not found")
    expect(halts).toHaveLength(1)
  })
})

describe("going on after a stop", () => {
  it("takes a new group, so that old orders are still turned away", async () => {
    const { gateway, exchange, request } = await setUp()
    const { floor } = exchange
    const [before] = floor.groups.keys()
    exchange.trouble(CREATE, { kind: "request late", ms: 120 })
    const placing = gateway.place(request())
    await later(20)
    await gateway.halt()
    await gateway.resume()
    expect(gateway.halted).toBeNull()
    expect(floor.groups.size).toBe(1)
    expect([...floor.groups.keys()]).not.toEqual([before])
    await placing
    await later(100)
    expect(floor.resting()).toEqual([])
    const order = await gateway.place(request({ ticker: B }))
    expect(order.status).toBe("resting")
  })

  it("is not stopped again by an order for the old group", async () => {
    const { gateway, exchange, request, halts } = await setUp()
    exchange.trouble(CREATE, { kind: "request slow", ms: 600 })
    const placing = gateway.place(request())
    await later(20)
    await gateway.halt()
    await gateway.resume()
    expect((await placing).error).toContain("order group not found")
    expect(gateway.halted).toBeNull()
    expect(halts).toEqual([])
  })

  it("does nothing when trading was not stopped", async () => {
    const { gateway, exchange } = await setUp()
    const before = [...exchange.floor.groups.keys()]
    await gateway.resume()
    expect([...exchange.floor.groups.keys()]).toEqual(before)
  })

  it("loses against a stop at the same time", async () => {
    const { gateway, exchange } = await setUp()
    await gateway.halt()
    exchange.trouble("POST /portfolio/order_groups/create", {
      kind: "answer late",
      ms: 60,
    })
    const resuming = gateway.resume()
    const stopping = later(30).then(() => gateway.halt())
    await expect(resuming).rejects.toThrow("stopped again")
    await stopping
    expect(gateway.halted).toBe("Trading was stopped.")
    const groups = [...exchange.floor.groups.values()]
    expect(groups.every(({ tripped }) => tripped)).toBe(true)

    await gateway.resume()
    expect(gateway.halted).toBeNull()
  })

  /** Every step of a resume at which a stop can come, in their order. */
  const MOMENTS = [
    ["before its new group exists", CREATE_GROUP, "request"],
    ["before it knows its new group", CREATE_GROUP, "answer"],
    ["before the groups are read", LIST_GROUPS, "request"],
    ["after the groups were read", LIST_GROUPS, "answer"],
    ["before the old group is gone", DELETE_GROUP, "request"],
    ["after the old group is gone", DELETE_GROUP, "answer"],
  ] as const

  /** A stopped gateway that reads the groups only when it is told to. */
  async function stopped() {
    const timing = { ...TIMING, routineMs: 1e9 }
    const setting = await setUp({}, { timing })
    await setting.gateway.halt()
    return setting
  }

  it.each(MOMENTS)(
    "loses against a stop from another process %s",
    async (_, call, what) => {
      const setting = await stopped()
      const { gateway, exchange } = setting
      const { arrived, release } = exchange.hold(call, what)
      // It fails when it finds out by itself. Otherwise Kalshi's message stops it again.
      const resuming = gateway.resume().catch(() => undefined)
      await arrived
      await connect(setting).gateway.halt()
      release()
      await resuming
      await eventually(() => {
        expect(gateway.halted).not.toBeNull()
      })
      expect(untripped(exchange)).toEqual([])

      // It still knows after a crash.
      gateway.stop()
      const next = connect(setting).gateway
      await next.start()
      expect(next.halted).toBe(STOPPED)
    }
  )

  it("says that another process stopped it before its new group existed, also when the socket lost that", async () => {
    const setting = await stopped()
    const { gateway, exchange } = setting
    exchange.muted.add("order_group_updates")
    const { arrived, release } = exchange.hold(CREATE_GROUP, "request")
    const resuming = gateway.resume()
    await arrived
    await connect(setting).gateway.halt()
    release()
    await expect(resuming).rejects.toThrow("stopped again")
    expect(gateway.halted).toBe(STOPPED)

    // From here on it knows about that stop, so this lifts it.
    await gateway.resume()
    expect(gateway.halted).toBeNull()
    expect(exchange.floor.groups.size).toBe(1)
    expect(untripped(exchange)).toHaveLength(1)
  })

  it("loses against a stop whose group it deletes before that one is tripped", async () => {
    const setting = await stopped()
    const { gateway, exchange } = setting
    const trip = exchange.hold(TRIP_GROUP, "request")
    const stopping = connect(setting).gateway.halt()
    await trip.arrived
    await gateway.resume()
    expect(gateway.halted).toBeNull()
    trip.release()
    await stopping
    await eventually(() => {
      expect(gateway.halted).toBe(BY_KALSHI)
    })
    expect(untripped(exchange)).toEqual([])
  })

  it("waits for a stop of its own that is still under way", async () => {
    const { gateway, exchange } = await setUp()
    const { arrived, release } = exchange.hold(LIST_GROUPS, "request")
    const stopping = gateway.halt()
    await arrived
    const resuming = gateway.resume()
    release()
    await Promise.all([stopping, resuming])
    expect(gateway.halted).toBeNull()
    expect(untripped(exchange)).toHaveLength(1)
  })

  it("loses against a stop from another process while it waits for its own", async () => {
    const timing = { ...TIMING, routineMs: 1e9 }
    const setting = await setUp({}, { timing })
    const { gateway, exchange } = setting
    // The other process finds the group still open and trips it. That alone would look like our own stop.
    exchange.trouble(TRIP_GROUP, { kind: "request lost" })
    const { arrived, release } = exchange.hold(LIST_GROUPS, "request")
    const stopping = gateway.halt()
    await arrived
    const resuming = expect(gateway.resume()).rejects.toThrow("stopped again")
    await connect(setting).gateway.halt()
    release()
    await Promise.all([stopping, resuming])
    expect(gateway.halted).toBe(STOPPED)
    expect(untripped(exchange)).toEqual([])
  })

  it("loses against a stop from another process whose group it trips itself", async () => {
    const timing = { ...TIMING, routineMs: 1e9 }
    const setting = await setUp({}, { timing })
    const { gateway, exchange } = setting
    const list = exchange.hold(LIST_GROUPS, "request")
    const stopping = gateway.halt()
    await list.arrived
    await eventually(() => {
      expect(untripped(exchange)).toEqual([])
    })
    const resuming = expect(gateway.resume()).rejects.toThrow("stopped again")
    // The other process has made its group, and our own stop finds it still open.
    const trip = exchange.hold(TRIP_GROUP, "request")
    const other = connect(setting).gateway.halt()
    await trip.arrived
    expect(untripped(exchange)).toHaveLength(1)
    list.release()
    await Promise.all([stopping, resuming])
    trip.release()
    await other
    expect(gateway.halted).toBe(STOPPED)
    expect(untripped(exchange)).toEqual([])
  })

  it("lifts every stop that came before it", async () => {
    const setting = await setUp()
    const { gateway, exchange } = setting
    // The lists have to tell.
    exchange.muted.add("order_group_updates")
    await gateway.halt()
    await connect(setting).gateway.halt()
    const from = exchange.requests.length
    const lists = () =>
      exchange.requests.slice(from).filter(({ call }) => call === LIST_GROUPS)
    await eventually(() => {
      expect(lists().length).toBeGreaterThan(1)
    })
    await gateway.resume()
    expect(gateway.halted).toBeNull()
    expect(exchange.floor.groups.size).toBe(1)
  })

  it("happens once when it is asked for twice", async () => {
    const { gateway, exchange, request } = await setUp()
    await gateway.halt()
    const removal = "DELETE /portfolio/order_groups"
    exchange.trouble(removal, { kind: "answer late", ms: 60 })
    const resuming = gateway.resume()
    await eventually(() => {
      expect(exchange.requests.at(-1)?.call).toContain(removal)
    })
    exchange.trouble("GET /portfolio/order_groups", {
      kind: "answer late",
      ms: 150,
    })
    const again = gateway.resume()
    await resuming
    const order = await gateway.place(request())
    expect(order.status).toBe("resting")
    const sent = exchange.requests.find(({ call }) => call === CREATE)
    expect(sent?.body).toHaveProperty("order_group_id")
    await again
    await gateway.halt()
    expect(exchange.floor.resting()).toEqual([])
  })

  it("does not outlast the end of the gateway", async () => {
    const { gateway } = await setUp()
    await gateway.halt()
    const resuming = gateway.resume()
    gateway.stop()
    await expect(resuming).rejects.toThrow("stopped again")
    expect(gateway.halted).toBe("The gateway is not running.")
    await gateway.start()
    expect(gateway.halted).toBe("Trading was stopped.")
  })

  it("does not mind that an old group is gone already", async () => {
    const { gateway, exchange } = await setUp()
    await gateway.halt()
    const removal = "DELETE /portfolio/order_groups"
    exchange.trouble(removal, { kind: "answer lost" })
    await gateway.resume()
    const removed = exchange.requests.filter(({ call }) =>
      call.startsWith(removal)
    )
    expect(removed).toHaveLength(2)
    expect(gateway.halted).toBeNull()
    expect(exchange.floor.groups.size).toBe(1)
  })

  it("stays stopped when Kalshi does not play along", async () => {
    const { gateway, exchange, request } = await setUp()
    await gateway.halt()
    exchange.trouble("POST /portfolio/order_groups/create", {
      kind: "refused",
      status: 400,
      code: "invalid_parameters",
    })
    await expect(gateway.resume()).rejects.toThrow("invalid parameters")
    expect((await gateway.place(request())).error).toBe("Trading was stopped.")
    await gateway.resume()
    expect((await gateway.place(request())).status).toBe("resting")
  })
})

describe("canceling", () => {
  it("is over when the end of the order is known, with every fill", async () => {
    const { gateway, exchange, request, latest, fills } = await setUp(
      {},
      PATIENT
    )
    const order = await gateway.place(request())
    exchange.muted.add("fill").add("user_orders")
    exchange.floor.trade(A, "no", 4_500, 1_200)
    await gateway.cancel(order)
    expect(latest(order.clientId)).toMatchObject({
      status: "canceled",
      filledQty: 200,
    })
    expect(fills.map(({ qty }) => qty)).toEqual([200])
    // Once more does no harm.
    await gateway.cancel(order)
  })

  it("finds out how an order ended that is gone already", async () => {
    const { gateway, exchange, request, latest } = await setUp({}, PATIENT)
    const order = await gateway.place(request())
    exchange.muted.add("fill").add("user_orders")
    exchange.floor.trade(A, "no", 4_500, 2_000)
    await gateway.cancel(order)
    expect(latest(order.clientId)).toMatchObject({
      status: "filled",
      filledQty: 500,
    })
  })

  it("waits for the answer to an order that is on its way", async () => {
    const { gateway, exchange, request } = await setUp()
    exchange.trouble(CREATE, { kind: "answer late", ms: 80 })
    exchange.muted.add("user_orders")
    const asked = request()
    const placing = gateway.place(asked)
    await gateway.cancel({ ...asked, orderId: null })
    expect(exchange.floor.resting()).toEqual([])
    expect((await placing).orderId).not.toBeNull()
  })

  it("is repeated when an answer gets lost", async () => {
    const { gateway, exchange, request, latest } = await setUp()
    const order = await gateway.place(request())
    exchange.trouble("DELETE", { kind: "request lost" })
    exchange.trouble("DELETE", { kind: "answer lost" })
    await gateway.cancel(order)
    expect(latest(order.clientId)?.status).toBe("canceled")
  })

  it("throws when it cannot be done", async () => {
    const { gateway, exchange, request } = await setUp()
    const order = await gateway.place(request())
    exchange.floor.paused = "exchange"
    await expect(gateway.cancel(order)).rejects.toThrow("exchange is paused")
    exchange.floor.paused = null

    exchange.trouble(CREATE, { kind: "request lost" })
    const lost = await gateway.place(request({ ticker: B }))
    await expect(gateway.cancel(lost)).rejects.toThrow("not known yet")
  })

  it("does not believe that an order is gone while Kalshi still shows it", async () => {
    const { gateway, exchange, request, latest } = await setUp()
    const order = await gateway.place(request())
    const { orderId, ticker } = byHand(exchange)
    const notFound = {
      kind: "refused",
      status: 404,
      code: "not_found",
    } as const
    exchange.trouble("DELETE", notFound, 2)
    await expect(gateway.cancel(order)).rejects.toThrow("not found")
    expect(latest(order.clientId)?.status).toBe("resting")
    const byNumber = { clientId: "", orderId, ticker }
    await expect(gateway.cancel(byNumber)).rejects.toThrow("not found")

    await gateway.cancel(order)
    await gateway.cancel(byNumber)
    expect(exchange.floor.resting()).toEqual([])
    // Now both really are gone.
    await gateway.cancel(byNumber)
  })

  it("ignores an answer that is about another order", async () => {
    const { gateway, exchange, request, latest } = await setUp({}, PATIENT)
    const order = await gateway.place(request())
    exchange.muted.add("user_orders")
    exchange.trouble("DELETE", {
      kind: "answer wrong",
      status: 200,
      body: { order_id: "another", reduced_by: "1.00", ts_ms: 1 },
    })
    await gateway.cancel(order)
    expect(latest(order.clientId)).toMatchObject({
      status: "canceled",
      filledQty: 0,
    })
    expect((await gateway.place(request())).status).toBe("resting")
  })

  it("takes an order of an earlier run by its number", async () => {
    const { gateway, exchange } = await setUp()
    const { orderId, ticker } = byHand(exchange)
    await gateway.cancel({ clientId: "earlier", orderId, ticker })
    expect(exchange.floor.resting()).toEqual([])
  })
})

describe("fills", () => {
  it("come once each, also those from while the socket was away", async () => {
    const { gateway, exchange, request, fills, latest } = await setUp()
    const order = await gateway.place(request())
    const { floor } = exchange
    floor.trade(A, "no", 4_500, 1_100)
    await eventually(() => {
      expect(fills).toHaveLength(1)
    })
    exchange.refuse = 503
    exchange.disconnect()
    floor.trade(A, "no", 4_500, 100)
    await later(30)
    exchange.refuse = null
    await eventually(() => {
      expect(latest(order.clientId)?.filledQty).toBe(200)
    })
    floor.trade(A, "no", 4_500, 300)
    await eventually(() => {
      expect(latest(order.clientId)?.status).toBe("filled")
    })
    await later(250)
    expect(fills.map(({ qty }) => qty)).toEqual([100, 100, 300])
    expect(new Set(fills.map(({ id }) => id)).size).toBe(3)
    expect(fills.map(({ fee }) => fee)).toEqual(
      floor.account(0).fills.map(({ fee }) => fee)
    )
  })

  it("are found when the socket loses one without a trace", async () => {
    const { gateway, exchange, request, fills, latest } = await setUp()
    const order = await gateway.place(request())
    exchange.skip("fill")
    exchange.floor.trade(A, "no", 4_500, 1_500)
    // The order's own news says that it filled. Without the fill it does not count as over.
    await later(5)
    await eventually(() => {
      expect(latest(order.clientId)?.status).toBe("filled")
    })
    expect(fills.map(({ qty }) => qty)).toEqual([500])
  })

  it("of orders placed by hand are not ours", async () => {
    const { exchange, fills, orders } = await setUp()
    byHand(exchange, { price: 4_700, qty: 200 })
    await later(250)
    expect(fills).toEqual([])
    expect(orders).toEqual([])
  })

  it("stop coming after unsubscribing", async () => {
    const { gateway, entry, fills } = await setUp()
    const more: Fill[] = []
    const stop = gateway.onFill((fill) => more.push(fill))
    await gateway.place(entry(100))
    stop()
    await gateway.place(entry(100))
    expect([more.length, fills.length]).toEqual([1, 2])
  })
})

describe("renewing", () => {
  it("keeps an order past its first expiry, and only then", async () => {
    const { gateway, exchange, clock, request, latest } = await setUp()
    const kept = await gateway.place(request())
    const left = await gateway.place(request({ ticker: B }))
    clock.jump(5_000)
    const until = inSeconds(clock.now(), 10)
    expect((await gateway.renew(kept, until)).expiresTs).toBe(until)
    // Asking again for the same changes nothing.
    expect((await gateway.renew(kept, until)).expiresTs).toBe(until)
    clock.jump((left.expiresTs ?? 0) - clock.now())
    await eventually(() => {
      expect(latest(left.clientId)?.status).toBe("canceled")
    })
    expect(exchange.floor.resting().map(({ orderId }) => orderId)).toEqual([
      kept.orderId,
    ])
    expect(latest(kept.clientId)?.status).toBe("resting")
  })

  it("reckons with the later expiry when the answer gets lost", async () => {
    const { gateway, exchange, clock, request } = await setUp()
    const order = await gateway.place(request())
    clock.jump(3_000)
    const until = inSeconds(clock.now(), 10)
    exchange.trouble(CREATE, { kind: "request lost" })
    expect((await gateway.renew(order, until)).expiresTs).toBe(until)
  })

  it("lets an order run out when something is wrong", async () => {
    const { gateway, exchange, clock, request } = await setUp()
    const order = await gateway.place(request())
    const { expiresTs } = order
    clock.jump(3_000)
    const until = inSeconds(clock.now(), 10)
    const renewed = async (ts = until) =>
      (await gateway.renew(order, ts)).expiresTs
    expect(await renewed(inSeconds(clock.now(), 60))).toBe(expiresTs)
    expect(await renewed(until + 1)).toBe(expiresTs)

    exchange.floor.paused = "trading"
    expect(await renewed()).toBe(expiresTs)
    exchange.floor.paused = null

    exchange.trouble(CREATE, { kind: "request lost" })
    await gateway.place(request())
    expect(await renewed()).toBe(expiresTs)

    const elsewhere = await gateway.place(request({ ticker: B }))
    exchange.refuse = 503
    exchange.disconnect()
    await eventually(() => {
      expect(gateway.problem).not.toBeNull()
    })
    expect((await gateway.renew(elsewhere, until + 1_000)).expiresTs).toBe(
      elsewhere.expiresTs
    )
    await expect(gateway.renew({ clientId: "?" }, until)).rejects.toThrow(
      "no order"
    )
  })
})

describe("without news from Kalshi", () => {
  it("nothing opens a position, but one can be closed", async () => {
    const { gateway, exchange, request, entry, exit, fills } = await setUp(
      {},
      PATIENT
    )
    await gateway.place(entry(300))
    exchange.refuse = 503
    exchange.disconnect()
    await eventually(() => {
      expect(gateway.problem).toContain("no news about our own orders")
    })
    const refused = await gateway.place(request())
    expect(refused).toMatchObject({ status: "rejected", orderId: null })
    expect(refused.error).toContain("no news about our own orders")
    const sold = await gateway.place(exit(300))
    expect(sold).toMatchObject({ status: "filled", filledQty: 300 })
    expect(fills.map(({ qty }) => qty)).toEqual([300, 300])

    exchange.refuse = null
    await eventually(() => {
      expect(gateway.problem).toBeNull()
    })
    expect(await gateway.place(request())).toMatchObject({ error: null })
  })

  it("lists that are far behind count as no news", async () => {
    const { gateway, exchange, request } = await setUp()
    exchange.lagMs = 6_000
    await eventually(() => {
      expect(gateway.problem).toContain("6 seconds behind")
    })
    const refused = await gateway.place(request())
    expect(refused.error).toContain("6 seconds behind")
    exchange.lagMs = 100
    await eventually(() => {
      expect(gateway.problem).toBeNull()
    })
    expect(await gateway.place(request())).toMatchObject({ error: null })
  })

  it("a slow answer does not make the lists look old", async () => {
    const { gateway, exchange, clock } = await setUp()
    const LIST = "GET /portfolio/orders"
    const slow = exchange.hold(LIST, "answer")
    const next = exchange.hold(LIST, "answer")
    await slow.arrived
    expect(gateway.problem).toBeNull()
    clock.jump(6_000)
    slow.release()
    // The look-up with the slow answer is over by now, and what it found still stands.
    await next.arrived
    expect(gateway.problem).toBeNull()
    next.release()
  })
})

describe("Kalshi's own view", () => {
  it("shows waiting orders, those placed by hand included", async () => {
    const { gateway, exchange, request, latest } = await setUp()
    const order = await gateway.place(request())
    const hand = byHand(exchange)
    exchange.floor.trade(A, "no", 4_500, 1_100)
    await eventually(() => {
      expect(latest(order.clientId)?.filledQty).toBe(100)
    })
    const [other, ours] = await gateway.openOrders()
    expect(ours).toEqual({
      ...order,
      filledQty: 100,
      avgPrice: 4_500,
      fees: exchange.floor.account(0).fills[0]?.fee,
      createdTs: ours?.createdTs,
      updatedTs: ours?.updatedTs,
    })
    expect(other).toMatchObject({
      clientId: "",
      orderId: hand.orderId,
      reason: "Not placed by this run.",
    })
  })
})

describe("after a crash", () => {
  it("finds out what became of the orders of the last run", async () => {
    const setting = await setUp()
    const { gateway, exchange, clock, request, entry } = setting
    const waiting = await gateway.place(request())
    gateway.stop()
    // All this happens while nobody looks.
    exchange.floor.trade(A, "no", 4_500, 1_200)
    const asked = entry(300, { ticker: B })
    clock.jump(60_000)

    const pending: Order = {
      ...asked,
      orderId: null,
      status: "unknown",
      filledQty: 0,
      avgPrice: null,
      fees: 0,
      createdTs: clock.now() - 60_000,
      updatedTs: clock.now() - 60_000,
      error: null,
    }
    const second = connect(setting)
    const settled = await second.gateway.start([waiting, pending])
    expect(
      settled.map(({ clientId, status, filledQty }) => [
        clientId,
        status,
        filledQty,
      ])
    ).toEqual([
      [waiting.clientId, "canceled", 200],
      [asked.clientId, "rejected", 0],
    ])
    expect(settled[0]?.avgPrice).toBe(4_500)
    // The position contains them, so they are not reported a second time.
    expect(second.fills).toEqual([])
    expect(await second.gateway.positions()).toMatchObject([{ qty: 200 }])
    expect(second.gateway.halted).toBeNull()
    expect((await second.gateway.place(request())).status).toBe("resting")
  })

  it("does not start while the end of an order that existed is unknown", async () => {
    const setting = await setUp()
    const { gateway, exchange, clock, request } = setting
    const order = await gateway.place(request())
    gateway.stop()
    clock.jump(60_000)
    const account = exchange.floor.account.bind(exchange.floor)
    const reads = vi
      .spyOn(exchange.floor, "account")
      .mockImplementation((lagMs) => ({ ...account(lagMs), orders: [] }))
    const timing = { ...TIMING, hopelessMs: 400 }
    const second = connect(setting, { timing })
    await expect(second.gateway.start([order])).rejects.toThrow(
      "could not be found out what became of an earlier order"
    )
    expect(second.latest(order.clientId)?.status).not.toBe("rejected")
    reads.mockRestore()
    const [settled] = await connect(setting).gateway.start([order])
    expect(settled?.status).toBe("canceled")
  })
})

describe("a subaccount of its own", () => {
  const OWN = { subaccount: 3 }

  it("asks nothing more when no subaccount is given", async () => {
    const { gateway, exchange } = await setUp()
    await gateway.balance()
    expect(exchange.requests.map(({ call }) => call)).not.toContain(SUBACCOUNTS)
  })

  it.each([{ lockedTo: 3 }, { lockedTo: null }])(
    "trades there with a key that may use it, locked to $lockedTo",
    async ({ lockedTo }) => {
      const setting = await openExchange()
      const { exchange, clock } = setting
      exchange.floor.openSubaccount(3, 500_000_000)
      exchange.lockedTo = lockedTo
      const { gateway } = connect(setting, OWN)
      await gateway.start()
      const order = await gateway.place({
        clientId: "one",
        ticker: A,
        book: "bid",
        price: 4_800,
        qty: 500,
        tif: "gtc",
        postOnly: false,
        reduceOnly: false,
        expiresTs: inSeconds(clock.now(), 10),
        reason: "test",
      })
      expect(order).toMatchObject({ status: "filled", filledQty: 500 })
      clock.jump(100)
      expect(await gateway.positions()).toMatchObject([{ ticker: A, qty: 500 }])
      // Kalshi says it in hundredths of a cent.
      const { cash } = exchange.floor.account(0, 3)
      expect(await gateway.balance()).toBe(Math.floor(cash / 100) * 100)
      // The main account has nothing of it.
      expect(exchange.floor.account(0)).toMatchObject({
        positions: [],
        orders: [],
        cash: 1_000_000_000,
      })
    }
  )

  it.each([
    {
      name: "a key for another subaccount",
      lockedTo: 3,
      subaccount: 4,
      says: "The trading key can use subaccount 3, and not subaccount 4. Pick an account that it can use on the Bot page, or use a key for subaccount 4.",
    },
    {
      name: "a locked key and no setting",
      lockedTo: 3,
      subaccount: undefined,
      says: "The trading key can use subaccount 3, and not the main account. Pick an account that it can use on the Bot page, or use a key for the main account.",
    },
    {
      name: "a locked key and the main account",
      lockedTo: 3,
      subaccount: 0,
      says: "The trading key can use subaccount 3, and not the main account. Pick an account that it can use on the Bot page, or use a key for the main account.",
    },
    {
      name: "a subaccount that does not exist",
      lockedTo: null,
      subaccount: 9,
      says: "The trading key can use the main account and subaccount 3, and not subaccount 9. Pick an account that it can use on the Bot page, or use a key for subaccount 9.",
    },
  ])("says what to change for $name", async (one) => {
    const setting = await openExchange()
    const { exchange } = setting
    exchange.floor.openSubaccount(3, 500_000_000)
    exchange.lockedTo = one.lockedTo
    const { gateway } = connect(setting, { subaccount: one.subaccount })
    await expect(gateway.start()).rejects.toThrow(one.says)
    await expect(gateway.balance()).rejects.toThrow(one.says)
    await expect(gateway.positions()).rejects.toThrow(one.says)
    expect(gateway.halted).toBe("The gateway is not running.")
    // Nothing was made or changed at Kalshi.
    expect([...exchange.floor.groups.values()]).toEqual([])

    // The next try asks again, so a change at Kalshi is enough.
    exchange.floor.openSubaccount(9, 500_000_000)
    exchange.lockedTo = one.subaccount ?? 0
    if (one.subaccount === 4) exchange.floor.openSubaccount(4, 500_000_000)
    await gateway.start()
    expect(gateway.halted).toBeNull()
  })

  it.each([
    {
      key: "a key that is locked to another one",
      lockedTo: 3,
      accounts: [
        { subaccount: 3, cash: 500_000_000, cashElsewhere: 200_000_000 },
      ],
    },
    {
      key: "a key that may use every account",
      lockedTo: null,
      accounts: [
        { subaccount: 0, cash: 1_000_000_000, cashElsewhere: 0 },
        { subaccount: 3, cash: 500_000_000, cashElsewhere: 200_000_000 },
        { subaccount: 12, cash: 0, cashElsewhere: 0 },
      ],
    },
  ])(
    "lists the accounts, before a start, with the cash that it could use there and the rest apart, for $key",
    async ({ lockedTo, accounts }) => {
      const setting = await openExchange()
      const { exchange } = setting
      exchange.floor.openSubaccount(12, 0)
      exchange.floor.openSubaccount(3, 500_000_000, 200_000_000)
      exchange.lockedTo = lockedTo
      const { gateway } = connect(setting, { subaccount: 9 })
      expect(await gateway.accounts()).toEqual(accounts)
    }
  )

  it("keeps Kalshi's own words when the question itself fails", async () => {
    const setting = await openExchange()
    setting.exchange.floor.openSubaccount(3, 500_000_000)
    setting.exchange.trouble(SUBACCOUNTS, {
      kind: "refused",
      status: 403,
      code: "insufficient_permissions",
    })
    const { gateway } = connect(setting, OWN)
    await expect(gateway.start()).rejects.toMatchObject({
      status: 403,
      code: "insufficient_permissions",
    })
  })

  it("takes nothing from what a person does in the main account", async () => {
    const { gateway, exchange, request, fills, orders, latest } = await setUp(
      {},
      OWN
    )
    const { floor } = exchange
    const group = floor.createGroup(3_000)
    const order = await gateway.place(request({ price: 4_600 }))
    const before = orders.length
    const cash = await gateway.balance()

    byHand(exchange, { price: 4_700, qty: 200 })
    byHand(exchange, { book: "ask", price: 4_500, qty: 100 })
    // An id has to be new in its own subaccount only, so this one is allowed.
    byHand(exchange, { price: 4_700, qty: 100, clientId: order.clientId })
    floor.deposit(200_000_000)
    floor.deposit(-900_000_000)
    floor.trip(group.id)
    await later(250)

    expect(fills).toEqual([])
    expect(orders.slice(before).filter(({ filledQty }) => filledQty)).toEqual(
      []
    )
    expect(latest(order.clientId)).toMatchObject({
      status: order.status,
      filledQty: 0,
      error: null,
    })
    expect(await gateway.positions()).toEqual([])
    expect(await gateway.balance()).toBe(cash)
    expect(await gateway.openOrders()).toHaveLength(1)
    expect(gateway.halted).toBeNull()
  })

  it("cancels its own orders when it stops, and none of the main account", async () => {
    const { gateway, exchange, request } = await setUp({}, OWN)
    const { floor } = exchange
    const group = floor.createGroup(3_000)
    const hand = byHand(exchange, { price: 4_300 })
    await gateway.place(request())
    await gateway.halt()
    expect(floor.resting().map(({ orderId }) => orderId)).toEqual([
      hand.orderId,
    ])
    expect(floor.groups.get(group.id)?.tripped).toBe(false)
  })
})

describe("an order that meets one placed by hand in another subaccount", () => {
  const OWN = { subaccount: 3 }

  it.each([
    { name: "at once", price: 4_600, qty: 500, filledQty: 0 },
    {
      name: "after a part has filled",
      price: 4_800,
      qty: 2_600,
      filledQty: 2_500,
    },
  ])(
    "ends $name without an error, and the one by hand stays",
    async ({ price, qty, filledQty }) => {
      const { gateway, exchange, entry, halts, clock } = await setUp({}, OWN)
      const hand = byHand(exchange, { book: "ask", price, qty: 100 })
      const order = await gateway.place(entry(qty))
      expect(order).toMatchObject({
        status: "canceled",
        filledQty,
        error: null,
      })
      expect(
        exchange.requests.findLast(({ call }) => call === CREATE)?.body
      ).toMatchObject({ self_trade_prevention_type: "taker_at_cross" })
      expect(hand).toMatchObject({ status: "resting", filled: 0 })
      expect(halts).toEqual([])
      expect(gateway.halted).toBeNull()

      // The next order trades as always once the other one is gone.
      exchange.floor.cancel(hand.orderId)
      exchange.floor.setBook(A, { bid: [[4_500, 1_000]], ask: [[4_700, 500]] })
      clock.jump(100)
      expect(await gateway.place(entry(200, { price: 4_800 }))).toMatchObject({
        filledQty: 200,
      })
    }
  )

  it("counts as canceled when the order by hand came later and Kalshi ends the one that waits", async () => {
    const { gateway, exchange, request, latest, halts } = await setUp({}, OWN)
    const order = await gateway.place(request({ price: 4_600 }))
    byHand(exchange, {
      book: "ask",
      price: 4_600,
      qty: 200,
      selfTrade: "maker",
    })
    await eventually(() => {
      expect(latest(order.clientId)).toMatchObject({
        status: "canceled",
        filledQty: 0,
        error: null,
      })
    })
    expect(halts).toEqual([])
    expect(gateway.halted).toBeNull()
  })
})
