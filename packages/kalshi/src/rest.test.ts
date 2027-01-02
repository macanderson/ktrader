import { describe, expect, it } from "vitest"

import type { TokenBudget } from "./budget"
import { DEMO_HOSTS, LIVE_HOSTS } from "./hosts"
import { KalshiError, KalshiRest, worthRetrying } from "./rest"
import type { RestOptions } from "./rest"

interface Reply {
  status?: number
  body?: unknown
  headers?: Record<string, string>
}
interface Request {
  method: string
  url: URL
  headers: Record<string, string>
  body: unknown
  init: RequestInit | undefined
}

/** A client talking to `answer` instead of Kalshi, with a clock that only moves when it sleeps. */
function connect(
  answer: (request: Request, nth: number) => Reply | Error,
  options: RestOptions = {}
) {
  let now = 1_799_180_000_000
  const requests: Request[] = []
  const slept: number[] = []
  const spent: number[] = []
  const budget: TokenBudget = {
    take: (cost) => {
      spent.push(cost)
      return Promise.resolve()
    },
    tryTake: () => true,
    correct: () => undefined,
  }
  const rest = new KalshiRest({
    hosts: { read: "https://read.test/v2", write: "https://write.test/v2" },
    // An unknown address counts as the real exchange.
    allowLive: true,
    budget,
    writeBudget: budget,
    now: () => now,
    random: () => 0.5,
    sleep: (ms) => {
      slept.push(ms)
      now += ms
      return Promise.resolve()
    },
    fetch: (input, init) => {
      const request = {
        method: init?.method ?? "GET",
        url: input as URL,
        headers: init?.headers as Record<string, string>,
        body: init?.body
          ? (JSON.parse(init.body as string) as unknown)
          : undefined,
        init,
      }
      requests.push(request)
      const reply = answer(request, requests.length)
      if (reply instanceof Error) return Promise.reject(reply)
      const text =
        typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body)
      return Promise.resolve(
        new Response(text, { status: reply.status, headers: reply.headers })
      )
    },
    ...options,
  })
  return { rest, requests, slept, spent }
}

const series = {
  series: {
    ticker: "KXBTC15M",
    title: "BTC 15 min",
    fee_type: "quadratic",
    fee_multiplier: 1,
    exchange_index: 2,
  },
}
const market = (ticker: string, close = "2027-01-05T20:30:00Z") => ({
  ticker,
  event_ticker: ticker.replace(/-[^-]*$/, ""),
  title: "BTC price up in next 15 mins?",
  yes_sub_title: "Target Price: $61,234.50",
  open_time: "2027-01-05T20:15:00Z",
  close_time: close,
  status: "active",
  yes_bid_dollars: "0.4300",
  yes_bid_size_fp: "10.00",
  yes_ask_dollars: "0.4500",
  yes_ask_size_fp: "20.00",
  last_price_dollars: "0.4400",
  volume_fp: "12.50",
  open_interest_fp: "9.00",
})

describe("sending", () => {
  it("reads from one host and writes to the other, and signs the path without the query", async () => {
    const signed: string[] = []
    const { rest, requests } = connect(() => ({ body: {} }), {
      sign: (method, path, now) => {
        signed.push(`${now}${method}${path}`)
        return { "KALSHI-ACCESS-KEY": "k" }
      },
    })
    await rest.send({
      method: "GET",
      path: "/markets/{ticker}",
      params: { ticker: "A/B" },
      query: { a: 1, b: null, c: ["x", "y"], d: undefined, e: true },
    })
    await rest.send({ method: "POST", path: "/orders", body: { n: 1 } })
    expect(requests.map(({ url }) => url.href)).toEqual([
      "https://read.test/v2/markets/A%2FB?a=1&c=x&c=y&e=true",
      "https://write.test/v2/orders",
    ])
    expect(signed).toEqual([
      "1799180000000GET/v2/markets/A%2FB",
      "1799180000000POST/v2/orders",
    ])
    expect(requests[1]).toMatchObject({
      body: { n: 1 },
      headers: {
        "KALSHI-ACCESS-KEY": "k",
        "content-type": "application/json",
      },
    })
    for (const { headers, init } of requests) {
      // With an Origin header Kalshi answers 403.
      expect(Object.keys(headers).join().toLowerCase()).not.toContain("origin")
      // An order must not be sent on to another address, nor a price come out of a cache.
      expect(init).toMatchObject({ redirect: "error", cache: "no-store" })
    }
  })

  describe("where it could cost real money", () => {
    const { read } = LIVE_HOSTS
    const change = (options: RestOptions, method: "POST" | "PUT" | "DELETE") =>
      connect(() => ({ body: {} }), options).rest.send({
        method,
        path: "/portfolio/events/orders",
      })

    it.each([
      LIVE_HOSTS.write,
      // The real exchange answers at more addresses than the one we use.
      "https://api.elections.kalshi.com/trade-api/v2",
      "https://external-api.demo.kalshi.co.example.com/trade-api/v2",
      "https://127.0.0.1.example.com/trade-api/v2",
    ])("only reads from %s, unless allowed exactly", async (write) => {
      const { rest, requests } = connect(() => ({ body: {} }), {
        hosts: { read, write },
        allowLive: undefined,
      })
      await rest.send({ method: "GET", path: "/portfolio/orders" })
      for (const method of ["POST", "PUT", "DELETE"] as const)
        await expect(
          rest.send({ method, path: "/portfolio/events/orders" })
        ).rejects.toThrow("not allowed")
      expect(requests.map(({ method }) => method)).toEqual(["GET"])

      const hosts = { read, write }
      const truthy = "true" as unknown as boolean
      await expect(
        change({ hosts, allowLive: truthy }, "POST")
      ).rejects.toThrow()
      expect(await change({ hosts, allowLive: true }, "POST")).toMatchObject({
        status: 200,
      })
    })

    it("is locked without any options as well", async () => {
      const order = {
        method: "POST",
        path: "/portfolio/events/orders",
      } as const
      await expect(new KalshiRest().send(order)).rejects.toThrow("not allowed")
    })

    it.each([
      DEMO_HOSTS.write,
      "http://127.0.0.1:8080/v2",
      "http://localhost:8080/v2",
    ])("lets practice orders through to %s", async (write) => {
      const options = { hosts: { read, write }, allowLive: false }
      expect(await change(options, "POST")).toMatchObject({ status: 200 })
    })

    it("goes by the address at the moment of sending", async () => {
      const hosts = { ...DEMO_HOSTS } as { read: string; write: string }
      const { rest, requests } = connect(() => ({ body: {} }), {
        hosts,
        allowLive: false,
      })
      hosts.write = LIVE_HOSTS.write
      await expect(
        rest.send({ method: "POST", path: "/portfolio/events/orders" })
      ).rejects.toThrow("not allowed")
      expect(requests).toEqual([])
      expect(() => Object.assign(DEMO_HOSTS, LIVE_HOSTS)).toThrow(TypeError)
    })
  })

  it.each([
    [
      '{"error":{"code":"not_found","message":"not found"}}',
      "not_found",
      "Kalshi answered 404: not found",
    ],
    [
      '{"code":"bad_request","message":"bad","details":"depth"}',
      "bad_request",
      "Kalshi answered 404: bad, depth",
    ],
    ['{"msg":"no such thing"}', null, "Kalshi answered 404: no such thing"],
    ["<html>", null, "Kalshi answered 404: no reason given"],
  ])("explains a refusal written as %s", async (body, code, message) => {
    const { rest } = connect(() => ({ status: 404, body }))
    const answer = await rest.send({ method: "DELETE", path: "/x" })
    expect(answer).toMatchObject({ status: 404, code, message })
  })

  it("says what the code for a refused size means, before Kalshi's own words", async () => {
    const error = { code: "invalid_order_size", message: "invalid count" }
    const { rest } = connect(() => ({ status: 400, body: { error } }))
    const { code, message } = await rest.send({ method: "DELETE", path: "/x" })
    // The code stays as Kalshi sent it, because that is what the bot goes by.
    expect(code).toBe("invalid_order_size")
    expect(message).toBe(
      "This market does not take an order of this size. Some markets trade whole contracts only. Kalshi answered 400: invalid count"
    )
  })

  it("does not pass on more of an explanation than anyone reads", async () => {
    const body = { message: "x".repeat(5_000) }
    const { rest } = connect(() => ({ status: 404, body }))
    const { message } = await rest.send({ method: "GET", path: "/x" })
    expect(message).toBe("Kalshi answered 404: ".padEnd(300, "x"))
  })

  it("says when no answer arrived, because the request may still have been carried out", async () => {
    const { rest, requests } = connect(() => new TypeError("fetch failed"))
    const answer = await rest.send({ method: "POST", path: "/orders" })
    expect(answer).toMatchObject({
      status: null,
      message: "The connection to Kalshi failed.",
      signedTs: 1_799_180_000_000,
    })
    // Once is all: only the caller knows whether trying again is safe.
    expect(requests).toHaveLength(1)
  })

  it("gives up after the time limit", async () => {
    const { rest } = connect(() => ({}), {
      timeoutMs: 5,
      fetch: (_, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"))
          })
        }),
    })
    const answer = await rest.send({ method: "GET", path: "/x" })
    expect(answer).toMatchObject({
      status: null,
      message: "Kalshi did not answer in time.",
    })
  })

  it("stops when it is called off", async () => {
    const stop = new AbortController()
    const { rest, requests } = connect(() => {
      stop.abort(new Error("page closed"))
      return new Error("aborted")
    })
    const reading = rest.read("/x", { signal: stop.signal })
    await expect(reading).rejects.toThrow("page closed")
    expect(requests).toHaveLength(1)
  })

  it("stops every read when the whole client is called off, and lets orders go on", async () => {
    const stop = new AbortController()
    const { rest, requests } = connect(
      () => {
        stop.abort(new Error("told to end"))
        return new Error("aborted")
      },
      { signal: stop.signal }
    )
    await expect(rest.read("/x")).rejects.toThrow("told to end")
    expect(requests).toHaveLength(1)
    const order = await rest.send({ method: "DELETE", path: "/orders" })
    expect(order.message).toBe("The connection to Kalshi failed.")
    expect(requests[1]?.init?.signal?.aborted).toBe(false)
  })
})

describe("reading", () => {
  it("tries again after a hiccup, waiting longer each time", async () => {
    const { rest, slept } = connect((_, nth) =>
      nth === 1
        ? { status: 503 }
        : nth === 2
          ? new TypeError("reset")
          : nth === 3
            ? { status: 200, body: '{"cut off' }
            : { body: { fine: true } }
    )
    await expect(rest.read("/x")).resolves.toEqual({ fine: true })
    expect(slept).toEqual([250, 500, 1_000])
  })

  it("stays away for as long as Kalshi asks", async () => {
    const { rest, slept } = connect((_, nth) =>
      nth === 1
        ? { status: 429, headers: { "retry-after": "7" } }
        : nth === 2
          ? { status: 429 }
          : { body: {} }
    )
    await rest.read("/x")
    expect(slept).toEqual([7_250, 1_500])
  })

  it("gives up when Kalshi sends us away for longer than a minute", async () => {
    const { rest, requests } = connect(() => ({
      status: 429,
      headers: { "retry-after": "3600" },
    }))
    await expect(rest.read("/x")).rejects.toMatchObject({ status: 429 })
    expect(requests).toHaveLength(1)
  })

  it("knows which refusals can get better by themselves", () => {
    const statuses = [null, 408, 429, 500, 503, 400, 401, 403, 404, 409]
    expect(statuses.filter((status) => worthRetrying({ status }))).toEqual([
      null,
      408,
      429,
      500,
      503,
    ])
  })

  it("does not ask again when the answer is no", async () => {
    const { rest, requests } = connect(() => ({
      status: 404,
      body: { error: { code: "not_found", message: "not found" } },
    }))
    const error = await rest.read("/x").catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(KalshiError)
    expect(error).toMatchObject({ status: 404, code: "not_found" })
    expect(requests).toHaveLength(1)
  })

  it("gives up in the end", async () => {
    const { rest, requests } = connect(() => ({ status: 500 }))
    await expect(rest.read("/x")).rejects.toMatchObject({ status: 500 })
    expect(requests).toHaveLength(4)
  })

  it("bears more refusals for a patient reader, and never waits much longer for that", async () => {
    const { rest, requests, slept } = connect(
      (_, nth) => (nth < 9 ? { status: 429 } : { body: { fine: true } }),
      { patience: 5 }
    )
    await expect(rest.read("/x")).resolves.toEqual({ fine: true })
    expect(requests).toHaveLength(9)
    expect(slept).toEqual([
      1_250, 1_500, 2_000, 3_000, 5_000, 8_500, 8_500, 8_500,
    ])
  })

  it("has no patience with an outage", async () => {
    const down = connect(() => ({ status: 500 }), { patience: 5 })
    await expect(down.rest.read("/x")).rejects.toMatchObject({ status: 500 })
    expect(down.requests).toHaveLength(4)

    const both = connect((_, nth) => ({ status: nth <= 3 ? 429 : 503 }), {
      patience: 5,
    })
    await expect(both.rest.read("/x")).rejects.toMatchObject({ status: 503 })
    expect(both.requests).toHaveLength(3 + 4)
  })
})

describe("the token budget", () => {
  it("charges what each endpoint costs and learns from the answers", async () => {
    const { rest, spent } = connect(({ url }) =>
      url.pathname === "/v2/markets/trades"
        ? { body: {}, headers: { "x-ratelimit-cost": "35" } }
        : { body: {} }
    )
    const get = (path: string) => rest.send({ method: "GET", path })
    await get("/markets")
    await get("/exchange/status")
    await get("/markets/trades")
    await get("/markets/trades")
    expect(spent).toEqual([100, 10, 50, 35])
  })

  it("empties when Kalshi refuses and follows what it says is left", async () => {
    const corrected: number[] = []
    const budget: TokenBudget = {
      take: () => Promise.resolve(),
      tryTake: () => true,
      correct: (remaining) => corrected.push(remaining),
    }
    const { rest } = connect(
      (_, nth) =>
        nth === 1
          ? { status: 429, headers: { "x-ratelimit-remaining": "40" } }
          : { body: {}, headers: { "x-ratelimit-remaining": "120" } },
      { budget }
    )
    await rest.read("/x")
    expect(corrected).toEqual([0, 120])
  })

  it("does not let reading hold up orders", async () => {
    const taken: string[] = []
    const named = (name: string): TokenBudget => ({
      take: () => Promise.resolve(void taken.push(name)),
      tryTake: () => true,
      correct: () => undefined,
    })
    const { rest } = connect(() => ({ body: {} }), {
      budget: named("reading"),
      writeBudget: named("writing"),
    })
    for (const method of ["GET", "POST", "PUT", "DELETE"] as const)
      await rest.send({ method, path: "/x" })
    expect(taken).toEqual(["reading", "writing", "writing", "writing"])
  })

  it("lets a stop go first", async () => {
    const { rest, spent } = connect(() => ({ body: {} }))
    await rest.send({ method: "PUT", path: "/stop", urgent: true })
    expect(spent).toEqual([])
  })
})

describe("series and events", () => {
  it("remembers a series for ten minutes", async () => {
    let now = 0
    const { rest, requests } = connect(() => ({ body: series }), {
      now: () => now,
    })
    await rest.series("KXBTC15M")
    now = 599_999
    await rest.series("KXBTC15M")
    expect(requests).toHaveLength(1)
    now = 600_000
    expect((await rest.series("KXBTC15M")).fees.multiplier).toBe(1)
    expect(requests).toHaveLength(2)
  })

  const event = (extra: object) => ({
    event: {
      event_ticker: "KXBTC15M-27JAN051530",
      series_ticker: "KXBTC15M",
      title: "Bitcoin up or down",
      markets: [market("KXBTC15M-27JAN051530-30")],
      ...extra,
    },
  })

  it("prices an event by its own fees when it has some", async () => {
    const override = { fee_type_override: "flat", fee_multiplier_override: 2 }
    const { rest, requests } = connect(() => ({ body: event(override) }))
    const { markets } = await rest.event("KXBTC15M-27JAN051530")
    expect(markets[0]?.spec.fees).toEqual({ kind: "flat", multiplier: 2 })
    expect(requests).toHaveLength(1)
  })

  it("prices it by its series otherwise", async () => {
    const { rest } = connect(({ url }) => ({
      body: url.pathname.includes("/series/") ? series : event({}),
    }))
    const { title, markets } = await rest.event("KXBTC15M-27JAN051530")
    expect(title).toBe("Bitcoin up or down")
    expect(markets).toMatchObject([
      {
        spec: {
          ticker: "KXBTC15M-27JAN051530-30",
          floorStrike: 61_234.5,
          fees: { kind: "quadratic", multiplier: 1 },
        },
        quote: { bid: 4_300, ask: 4_500, ts: 1_799_180_000_000 },
        volume: 1_250,
        openInterest: 900,
      },
    ])
  })
})

describe("markets", () => {
  const listing =
    (pages: object[][], cursor: (page: number) => string) =>
    ({ url }: Request): Reply => {
      if (url.pathname.includes("/series/")) return { body: series }
      const page = Number(url.searchParams.get("cursor") ?? 0)
      return { body: { markets: pages[page] ?? [], cursor: cursor(page) } }
    }

  it("reads every page and asks for the fees once", async () => {
    const pages = [
      [market("KXBTC15M-A-1"), market("KXBTC15M-B-1")],
      [market("KXBTC15M-C-1")],
    ]
    const { rest, requests } = connect(
      listing(pages, (page) => (page === 0 ? "1" : ""))
    )
    const found = await rest.markets({
      seriesTicker: "KXBTC15M",
      status: "settled",
      closesFrom: 1_799_000_000_500,
    })
    expect(found.map(({ spec }) => spec.ticker)).toEqual([
      "KXBTC15M-A-1",
      "KXBTC15M-B-1",
      "KXBTC15M-C-1",
    ])
    expect(requests).toHaveLength(3)
    expect(Object.fromEntries(requests[0]?.url.searchParams ?? [])).toEqual({
      limit: "1000",
      series_ticker: "KXBTC15M",
      status: "settled",
      min_close_ts: "1799000000",
    })
  })

  it("goes on behind an empty page, and lists a market once that is on two pages", async () => {
    const [a, b] = [market("KXBTC15M-A-1"), market("KXBTC15M-B-1")]
    const { rest } = connect(
      listing([[a], [], [a, b]], (page) => (page < 2 ? String(page + 1) : ""))
    )
    const found = await rest.markets({ seriesTicker: "KXBTC15M" })
    expect(found.map(({ spec }) => spec.ticker)).toEqual([a.ticker, b.ticker])
  })

  it("finds the series of each market when asked for single ones", async () => {
    const tickers = ["KXBTC15M-A-1", "KXBTCD-B-T1", "KXBTCD-C-T1"]
    const { rest, requests } = connect(
      listing([tickers.map((ticker) => market(ticker))], () => "")
    )
    const found = await rest.markets({ tickers })
    expect(found.map(({ spec }) => spec.seriesTicker)).toEqual([
      "KXBTC15M",
      "KXBTCD",
      "KXBTCD",
    ])
    expect(requests.map(({ url }) => url.pathname)).toEqual([
      "/v2/markets",
      "/v2/series/KXBTC15M",
      "/v2/series/KXBTCD",
    ])
    expect(requests[0]?.url.searchParams.get("tickers")).toBe(tickers.join())
  })

  it("says when Kalshi settled a market, and leaves out what is no time", async () => {
    const settled = [
      { settlement_ts: "2027-01-05T17:16:00Z" },
      { settlement_ts: null },
      { settlement_ts: "soon" },
      {},
    ].map((row, index) => ({ ...market(`KXBTC15M-A-${index}`), ...row }))
    const { rest } = connect(listing([settled], () => ""))
    const found = await rest.markets({ seriesTicker: "KXBTC15M" })
    expect(found.map(({ settledTs }) => settledTs)).toEqual([
      Date.UTC(2027, 0, 5, 17, 16),
      undefined,
      undefined,
      undefined,
    ])
  })

  it("does not go round in circles when Kalshi repeats a page marker", async () => {
    const { rest, requests } = connect(
      listing([[market("KXBTC15M-A-1")]], () => "0")
    )
    await rest.markets({ seriesTicker: "KXBTC15M" })
    const lists = requests.filter(({ url }) => url.pathname === "/v2/markets")
    expect(lists).toHaveLength(2)
  })

  it("stops reading the archive once everything is older than asked", async () => {
    const days = ["05", "04", "03", "02", "01"]
    const pages = days.map((day) => [
      market(`KXBTC15M-D${day}-1`, `2027-01-${day}T12:00:00Z`),
    ])
    pages.splice(1, 0, [])
    const { rest, requests } = connect(
      listing(pages, (page) => String(page + 1))
    )
    const found = await rest.markets({
      seriesTicker: "KXBTC15M",
      archive: true,
      closesFrom: Date.parse("2027-01-03T12:00:00Z"),
      closesTo: Date.parse("2027-01-04T12:00:00Z"),
    })
    expect(found.map(({ spec }) => spec.ticker)).toEqual([
      "KXBTC15M-D04-1",
      "KXBTC15M-D03-1",
    ])
    const lists = requests.filter(({ url }) => url.pathname.endsWith("markets"))
    expect(lists.map(({ url }) => url.pathname)).toEqual(
      Array<string>(5).fill("/v2/historical/markets")
    )
    // The archive takes no times.
    expect([...(lists[0]?.url.searchParams.keys() ?? [])]).toEqual([
      "limit",
      "series_ticker",
    ])
  })
})

describe("books", () => {
  it("asks for at most a hundred at a time", async () => {
    const { rest, requests } = connect(({ url }) => ({
      body: {
        orderbooks: url.searchParams.getAll("tickers").map((ticker) => ({
          ticker,
          orderbook_fp: { yes_dollars: [["0.4000", "5.00"]], no_dollars: [] },
        })),
      },
    }))
    const tickers = Array.from({ length: 101 }, (_, i) => `T-${i}`)
    const books = await rest.books(tickers)
    expect(books.map(({ ticker }) => ticker)).toEqual(tickers)
    expect(books[0]?.bids).toEqual([{ price: 4_000, qty: 500 }])
    expect(requests).toHaveLength(2)
  })
})

describe("trades", () => {
  const trade = (id: string, ms: number) => ({
    trade_id: id,
    ticker: "T",
    count_fp: "1.00",
    yes_price_dollars: "0.5000",
    taker_outcome_side: "yes",
    created_time: new Date(1_799_180_000_000 + ms).toISOString(),
    is_block_trade: false,
  })

  it("puts them in order, once each, and keeps to the period", async () => {
    // Two pages that overlap, newest first, and two trades in the same millisecond.
    const pages = [
      [trade("e", 900), trade("d2", 500), trade("d1", 500), trade("c", 400)],
      [trade("c", 400), trade("b", 250), trade("a", 100)],
    ]
    const { rest, requests } = connect(({ url }) => {
      const page = Number(url.searchParams.get("cursor") ?? 0)
      return { body: { trades: pages[page], cursor: page === 0 ? "1" : "" } }
    })
    const prints = await rest.trades("T", {
      fromTs: 1_799_180_000_250,
      toTs: 1_799_180_000_500,
    })
    expect(prints.map(({ id }) => id)).toEqual(["b", "c", "d1", "d2"])
    // Kalshi only takes whole seconds, so ask for a little more and cut it here.
    expect(requests[0]?.url.searchParams.get("min_ts")).toBe("1799180000")
    expect(requests[0]?.url.searchParams.get("max_ts")).toBe("1799180001")
  })

  it("hands over every page that has more behind it, inside the period", async () => {
    const pages = [
      [trade("d", 4), trade("c", 3)],
      [trade("b", 2), trade("a", 1)],
      [trade("z", 0)],
    ]
    const { rest } = connect((_, nth) => ({
      body: { trades: pages[nth - 1], cursor: nth < 3 ? `more ${nth}` : "" },
    }))
    const seen: string[][] = []
    const prints = await rest.trades("T", {
      toTs: 1_799_180_000_003,
      onPage: (page) => seen.push(page.map(({ id }) => id)),
    })
    expect(seen).toEqual([["c"], ["b", "a"]])
    expect(prints.map(({ id }) => id)).toEqual(["z", "a", "b", "c"])
  })

  it("can take only the latest ones, or read the archive", async () => {
    const pages = [
      [trade("d", 4), trade("c", 3)],
      [trade("b", 2), trade("a", 1)],
    ]
    const { rest, requests } = connect((_, nth) => ({
      body: { trades: pages[nth - 1], cursor: `more ${nth}` },
    }))
    const prints = await rest.trades("T", { max: 3, archive: true })
    expect(prints.map(({ id }) => id)).toEqual(["b", "c", "d"])
    expect(requests).toHaveLength(2)
    expect(requests[0]?.url.pathname).toBe("/v2/historical/trades")
    expect(requests[0]?.url.searchParams.get("limit")).toBe("3")
  })
})

describe("candles", () => {
  const side = {
    open_dollars: "0.4000",
    high_dollars: "0.4000",
    low_dollars: "0.4000",
    close_dollars: "0.4000",
  }
  const candle = (end: number) => ({
    end_period_ts: end,
    yes_bid: side,
    yes_ask: side,
    price: {},
    volume_fp: "0.00",
  })
  const from = 1_799_180_000_000

  it("keeps within what Kalshi answers in one go", async () => {
    const { rest, requests } = connect(({ url }) => ({
      body: {
        markets: (url.searchParams.get("market_tickers") ?? "")
          .split(",")
          .map((market_ticker) => ({
            market_ticker,
            candlesticks: [candle(Number(url.searchParams.get("end_ts")))],
          })),
      },
    }))
    const tickers = Array.from({ length: 130 }, (_, i) => `T-${i}`)
    // 200 minutes: at most 49 markets fit under 10,000 periods.
    const found = await rest.candles(tickers, {
      fromTs: from,
      toTs: from + 200 * 60_000,
      minutes: 1,
    })
    expect([...found.keys()]).toEqual(tickers)
    expect(requests).toHaveLength(3)
    for (const { url } of requests) {
      const asked = (url.searchParams.get("market_tickers") ?? "").split(",")
      const span =
        Number(url.searchParams.get("end_ts")) -
        Number(url.searchParams.get("start_ts"))
      expect(asked.length * (span / 60)).toBeLessThanOrEqual(10_000)
    }
  })

  it("reads a long period in parts and joins them without repeats", async () => {
    const { rest, requests } = connect(({ url }) => {
      const start = Number(url.searchParams.get("start_ts"))
      const end = Number(url.searchParams.get("end_ts"))
      return {
        body: {
          markets: [
            { market_ticker: "T", candlesticks: [candle(end), candle(start)] },
          ],
        },
      }
    })
    const week = 7 * 24 * 60 * 60_000
    const found = await rest.candles(["T"], {
      fromTs: from,
      toTs: from + week,
      minutes: 1,
    })
    expect(requests).toHaveLength(3)
    expect(found.get("T")?.map(({ endTs }) => endTs)).toEqual([
      from,
      from + 5_000 * 60_000,
      from + 10_000 * 60_000,
      from + week,
    ])
  })

  it("reads the archive one market at a time", async () => {
    const { rest, requests } = connect(() => ({
      body: { candlesticks: [candle(1_799_180_060)] },
    }))
    const period = { fromTs: from, toTs: from + 900_000, minutes: 1 } as const
    const found = await rest.candles(["A", "B"], { ...period, archive: true })
    expect(found.get("B")).toHaveLength(1)
    expect(requests.map(({ url }) => url.pathname)).toEqual([
      "/v2/historical/markets/A/candlesticks",
      "/v2/historical/markets/B/candlesticks",
    ])
  })
})

describe("the archive", () => {
  it("is known to begin where Kalshi says", async () => {
    const { rest } = connect(() => ({
      body: {
        market_settled_ts: "2026-11-01T00:00:00Z",
        trades_created_ts: "2026-11-02T00:00:00Z",
      },
    }))
    expect(await rest.cutoff()).toEqual({
      marketsTs: Date.parse("2026-11-01T00:00:00Z"),
      tradesTs: Date.parse("2026-11-02T00:00:00Z"),
    })
  })
})

describe("the time in Kalshi's answers", () => {
  const DATE = "Thu, 31 Dec 2026 12:00:00 GMT"
  const NOON = Date.parse(DATE)

  /** What an answer with these headers, 200 ms after the question, says about a clock that is right. */
  async function witnessed(headers: Record<string, string>, status = 200) {
    let ts = NOON + 300
    const said: number[][] = []
    const { rest } = connect(
      () => {
        ts += 200
        return { status, body: {}, headers }
      },
      {
        measure: {
          base: () => ts,
          witness: (...limits) => said.push(limits),
        },
      }
    )
    await rest.send({ method: "GET", path: "/markets" })
    return said
  }

  it("tells how far Kalshi's clock is ahead, at least and at most, with a refusal too", async () => {
    for (const status of [200, 401, 503])
      expect(await witnessed({ date: DATE }, status)).toEqual([[-500, 700]])
  })

  it("says nothing without a date, with one that makes no sense, and out of a cache", async () => {
    for (const headers of [{}, { date: "soon" }, { date: DATE, age: "7" }])
      expect(await witnessed(headers as Record<string, string>)).toEqual([])
    expect(await witnessed({ date: DATE, age: "0" })).toHaveLength(1)
  })
})
