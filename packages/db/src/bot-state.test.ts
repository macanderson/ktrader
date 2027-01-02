import { CONTRACT, DOLLAR, MOST_QTY, type SignalLine } from "@ktrader/core"
import { openAccount, recordFill } from "@ktrader/core/risk/account"
import { noteFill, startOrder } from "@ktrader/core/risk/order-machine"
import { NEW_RULE_STATE } from "@ktrader/core/sim/rule-engine"
import { market } from "@ktrader/core/sim/testing"
import { beforeEach, describe, expect, it } from "vitest"

import { type DocumentStore, memoryStore } from "./blob"
import { chainSignal, NO_SIGNALS } from "./bot-signals"
import {
  type BotSaved,
  readBotState,
  replaceBotState,
  takeBotLease,
} from "./bot-state"
import { NOW, RULE } from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const other: Viewer = { userId: "other", role: "owner" }
const LEASE_MS = 90_000
const TICKER = "KXBTC15M-27JAN051215-15"

const fresh = (): Omit<BotSaved, "lease"> => ({
  version: 1,
  mode: "paper",
  shelved: {},
  run: null,
  account: openAccount(1_000 * DOLLAR),
  ledger: {},
  booked: {},
  fills: {},
  rules: {},
  markets: {},
  results: {},
  signals: { head: NO_SIGNALS, outbox: [], watching: [], refused: {} },
  unsaved: { orders: [], fills: [] },
})

const shift = (holder: string, startedTs = NOW) => ({
  holder,
  startedTs,
  endsTs: null,
})

/** Books with one order, one fill and a run: every part of the state has something in it. */
function busy(): Omit<BotSaved, "lease"> {
  const request = {
    ticker: TICKER,
    book: "bid" as const,
    price: 5_000,
    qty: CONTRACT,
    tif: "gtc" as const,
    postOnly: false,
    reduceOnly: false,
    expiresTs: NOW + 3_000,
    reason: "A test.",
    clientId: "r1-T-1",
  }
  const fill = {
    id: "f1",
    orderId: "o1",
    clientId: request.clientId,
    ticker: request.ticker,
    ts: NOW,
    book: "bid" as const,
    price: 5_000,
    qty: CONTRACT,
    fee: 17_500,
    maker: false,
  }
  const started = startOrder({}, { request, until: null }, NOW)
  if (!started) throw new Error("The order could not be started.")
  return {
    ...fresh(),
    run: {
      id: "r1",
      mode: "paper",
      startedTs: NOW,
      endedTs: null,
      stopReason: null,
      note: "",
      rule: RULE,
      checksum: "r1-0123456789abcdef0123456789ab",
      counted: false,
      carried: 0,
    },
    account: recordFill(openAccount(1_000 * DOLLAR), fill),
    ledger: noteFill(started, fill),
    booked: { [request.clientId]: { value: 5_000 * CONTRACT, fees: 17_500 } },
    fills: { [request.ticker]: ["f1"] },
    unsaved: { orders: [], fills: [fill] },
  }
}

let store: DocumentStore
beforeEach(() => {
  store = memoryStore()
})

describe("a market that was settled between yes and no", () => {
  const between = (paid: number): Omit<BotSaved, "lease"> => {
    const books = busy()
    return {
      ...books,
      account: { ...books.account, results: { [TICKER]: paid } },
      markets: {
        [TICKER]: market({ ticker: TICKER, status: "settled", payout: paid }),
      },
      results: { [TICKER]: { result: paid, ts: NOW } },
    }
  }
  const saveAndRead = async (books: Omit<BotSaved, "lease">) => {
    await takeBotLease(store, owner, shift("a"), NOW, LEASE_MS, () => books)
    return readBotState(store, owner)
  }

  it("comes back from the store with what it paid", async () => {
    const { saved } = await saveAndRead(between(4_000))
    expect(saved).toMatchObject(between(4_000))
  })

  it.each([0, 10_000, 4_000.5])(
    "is not saved with %s: that is no value between them",
    async (paid) => {
      await expect(saveAndRead(between(paid))).rejects.toThrow(
        "Refused to save"
      )
    }
  )
})

describe("the bot's lease", () => {
  it("goes to the first process, with new books", async () => {
    const answer = await takeBotLease(
      store,
      owner,
      shift("a"),
      NOW,
      LEASE_MS,
      fresh
    )
    expect(answer).toMatchObject({
      kind: "taken",
      saved: {
        lease: { holder: "a", startedTs: NOW, leaseUntil: NOW + LEASE_MS },
        account: { cash: 1_000 * DOLLAR },
      },
    })
    expect((await readBotState(store, owner)).saved?.lease.holder).toBe("a")
  })

  it("is refused to a second process while the first one holds it", async () => {
    await takeBotLease(store, owner, shift("a"), NOW, LEASE_MS, fresh)
    for (const now of [NOW, NOW + 1_000, NOW + LEASE_MS - 1]) {
      const answer = await takeBotLease(
        store,
        owner,
        shift("b"),
        now,
        LEASE_MS,
        fresh
      )
      expect(answer).toMatchObject({ kind: "held", lease: { holder: "a" } })
    }
    expect((await readBotState(store, owner)).saved?.lease.holder).toBe("a")
  })

  it("can be taken once it has run out, and the books come along", async () => {
    const first = await takeBotLease(
      store,
      owner,
      shift("a"),
      NOW,
      LEASE_MS,
      busy
    )
    if (first.kind !== "taken") throw new Error("The lease was not taken.")
    const answer = await takeBotLease(
      store,
      owner,
      shift("b", NOW + LEASE_MS),
      NOW + LEASE_MS,
      LEASE_MS,
      fresh
    )
    if (answer.kind !== "taken") throw new Error("The lease was not taken.")
    const { lease: _, ...books } = answer.saved
    expect(books).toEqual(busy())
    expect(answer.saved.lease).toEqual({
      holder: "b",
      startedTs: NOW + LEASE_MS,
      endsTs: null,
      leaseUntil: NOW + 2 * LEASE_MS,
    })
  })

  it("can be taken before its end when nobody has renewed it for a lease time, and only as long as it is the same one", async () => {
    // Written by a clock that ran an hour ahead: by the right clock it ends in an hour.
    const ahead = NOW + 3_600_000
    await takeBotLease(store, owner, shift("a", ahead), ahead, LEASE_MS, busy)
    const seen = { holder: "a", leaseUntil: ahead + LEASE_MS }
    const ask = (
      abandoned: { holder: string; leaseUntil: number } | null
    ): ReturnType<typeof takeBotLease> =>
      takeBotLease(store, owner, shift("b"), NOW, LEASE_MS, fresh, abandoned)
    // Without having watched it, the lease holds.
    expect(await ask(null)).toMatchObject({ kind: "held" })
    // Another lease than the one that was watched holds too: the holder renewed it meanwhile.
    for (const other of [
      { ...seen, leaseUntil: seen.leaseUntil - 1 },
      { ...seen, holder: "c" },
    ])
      expect(await ask(other)).toMatchObject({ kind: "held" })
    const answer = await ask(seen)
    if (answer.kind !== "taken") throw new Error("The lease was not taken.")
    const { lease, ...books } = answer.saved
    expect(books).toEqual(busy())
    expect(lease).toMatchObject({ holder: "b", leaseUntil: NOW + LEASE_MS })
  })

  it("can be taken at once when the holder gave it up", async () => {
    const first = await takeBotLease(
      store,
      owner,
      shift("a"),
      NOW,
      LEASE_MS,
      fresh
    )
    if (first.kind !== "taken") throw new Error("The lease was not taken.")
    const released = {
      ...first.saved,
      lease: { ...first.saved.lease, leaseUntil: 0 },
    }
    expect(await replaceBotState(store, owner, released, first.etag)).not.toBe(
      null
    )
    const answer = await takeBotLease(
      store,
      owner,
      shift("b"),
      NOW + 1,
      LEASE_MS,
      fresh
    )
    expect(answer).toMatchObject({
      kind: "taken",
      saved: { lease: { holder: "b" } },
    })
  })

  it("goes to one of two processes that ask at the same moment", async () => {
    const first = await takeBotLease(
      store,
      owner,
      shift("a"),
      NOW,
      LEASE_MS,
      fresh
    )
    if (first.kind !== "taken") throw new Error("The lease was not taken.")
    const later = NOW + LEASE_MS
    const answers = await Promise.all(
      ["b", "c", "d"].map((holder) =>
        takeBotLease(store, owner, shift(holder, later), later, LEASE_MS, fresh)
      )
    )
    expect(answers.filter(({ kind }) => kind === "taken")).toHaveLength(1)
    expect(answers.filter(({ kind }) => kind === "held")).toHaveLength(2)
    const holder = (await readBotState(store, owner)).saved?.lease.holder
    for (const answer of answers)
      if (answer.kind === "held") expect(answer.lease.holder).toBe(holder)
  })

  it("takes the old holder's right to write away", async () => {
    const first = await takeBotLease(
      store,
      owner,
      shift("a"),
      NOW,
      LEASE_MS,
      fresh
    )
    if (first.kind !== "taken") throw new Error("The lease was not taken.")
    const later = NOW + LEASE_MS
    await takeBotLease(store, owner, shift("b", later), later, LEASE_MS, fresh)
    // The first process wakes up late and tries to go on.
    const late = {
      ...first.saved,
      lease: { ...first.saved.lease, leaseUntil: later + LEASE_MS },
    }
    expect(await replaceBotState(store, owner, late, first.etag)).toBe(null)
    expect((await readBotState(store, owner)).saved?.lease.holder).toBe("b")
  })

  it("belongs to one person", async () => {
    await takeBotLease(store, owner, shift("a"), NOW, LEASE_MS, busy)
    expect(await readBotState(store, other)).toEqual({
      saved: null,
      etag: null,
      problem: null,
    })
    const answer = await takeBotLease(
      store,
      other,
      shift("b"),
      NOW,
      LEASE_MS,
      fresh
    )
    expect(answer).toMatchObject({
      kind: "taken",
      saved: { run: null, ledger: {} },
    })
    expect((await readBotState(store, owner)).saved?.run?.id).toBe("r1")
  })
})

describe("the bot's saved state", () => {
  const write = (saved: unknown): Promise<unknown> =>
    store.write("bot/owner/state.json", JSON.stringify(saved))
  const lease = { ...shift("a"), leaseUntil: NOW + LEASE_MS }

  it("comes back as it was saved", async () => {
    const saved: BotSaved = { ...busy(), lease }
    const etag = await replaceBotState(store, owner, saved, null)
    expect(etag).not.toBe(null)
    expect(await readBotState(store, owner)).toEqual({
      saved,
      etag,
      problem: null,
    })
  })

  it("is saved with an order as large as contracts can be counted, because a bot that cannot save sends nothing", async () => {
    const line: SignalLine = {
      kind: "signal",
      ts: NOW,
      runId: "r1",
      ticker: TICKER,
      closeTs: NOW + 300_000,
      side: "yes",
      reason: "A test.",
      quote: { ts: NOW, bid: 100, bidQty: 0, ask: 200, askQty: 0 },
      book: null,
      model: 0.5,
      blended: 0.5,
      index: 50_000,
      order: {
        clientId: "r1-T-1",
        book: "bid",
        price: 100,
        qty: MOST_QTY,
        expiresTs: null,
      },
      refused: null,
    }
    const entry = chainSignal(NO_SIGNALS, line)
    const head = { seq: entry.seq, hash: entry.hash }
    const { signals } = fresh()
    const saved: BotSaved = {
      ...busy(),
      lease,
      signals: { ...signals, head, outbox: [entry] },
    }
    await replaceBotState(store, owner, saved, null)
    expect((await readBotState(store, owner)).saved).toEqual(saved)
  })

  it("keeps what a turn that bids first has decided, at every moment of the turn", async () => {
    const turn = { side: "yes" as const, ts: NOW, index: 50_000 }
    const bidding = { ...turn, from: 0, goal: CONTRACT, limit: 6_000 }
    // After the bid the limit is used up. An older bot saved none of the three.
    // `byModel`: a Kelly stake by a model sizes it, and `offer` is what it was sized at.
    const byModel = {
      ...bidding,
      byModel: true as const,
      offer: 5_900,
      sizedOdds: 0.9,
    }
    const moments = [
      bidding,
      byModel,
      { ...turn, from: 0, goal: CONTRACT },
      turn,
    ]
    for (const attempt of moments) {
      const rules = { [TICKER]: { ...NEW_RULE_STATE, sent: 1, attempt } }
      await write({ ...busy(), lease, rules })
      const { saved, problem } = await readBotState(store, owner)
      expect(problem).toBeNull()
      expect(saved?.rules).toEqual(rules)
    }
    const damaged = [
      { limit: -1 },
      { limit: 10_001 },
      { limit: 60.5 },
      { goal: 0.5 },
      { from: "0" },
      { byModel: false },
      { offer: 10_001 },
    ]
    for (const wrong of damaged) {
      const attempt = { ...bidding, ...wrong }
      const rules = { [TICKER]: { ...NEW_RULE_STATE, sent: 1, attempt } }
      await write({ ...busy(), lease, rules })
      const { saved, problem } = await readBotState(store, owner)
      expect(saved).toBeNull()
      expect(problem).not.toBeNull()
    }
  })

  it("keeps what a rule with a pace of its own remembers, and does without it for every other rule", async () => {
    const paced = { ...NEW_RULE_STATE, lineTurn: NOW, recent: [NOW, NOW + 1] }
    for (const state of [paced, NEW_RULE_STATE]) {
      const rules = { [TICKER]: state }
      await write({ ...busy(), lease, rules })
      const { saved, problem } = await readBotState(store, owner)
      expect(problem).toBeNull()
      expect(saved?.rules).toEqual(rules)
    }
    for (const wrong of [
      { recent: "many" },
      { recent: [-1] },
      { lineTurn: "x" },
    ]) {
      await write({
        ...{ ...busy(), lease },
        rules: { [TICKER]: { ...paced, ...wrong } },
      })
      expect((await readBotState(store, owner)).saved).toBeNull()
    }
  })

  it("comes back without the kept fills when an older bot saved it, and is refused when they are damaged", async () => {
    const good: BotSaved = { ...busy(), lease }
    const { trades, ...older } = good.account
    expect(Object.keys(trades ?? {})).not.toEqual([])
    await write({ ...good, account: older })
    expect((await readBotState(store, owner)).saved?.account).toEqual(older)
    await write({ ...good, account: { ...older, trades: { "TEST-1": 7 } } })
    const { saved, problem } = await readBotState(store, owner)
    expect(saved).toBeNull()
    expect(problem).not.toBeNull()
  })

  it("is refused without the parts the limits need, and says which", async () => {
    const good: BotSaved = { ...busy(), lease }
    const { settled: _s, ...noSettled } = good.account
    const { peak: _p, ...noPeak } = good.account
    const [[id, tracked] = []] = Object.entries(good.ledger)
    if (id === undefined || !tracked) throw new Error("The ledger is empty.")
    const { booked: _b, ...noBooked } = tracked
    const { mayHaveClosed: _m, ...noMayHaveClosed } = tracked
    const cases: [unknown, string][] = [
      [{ ...good, account: noSettled }, 'The saved books have no "settled".'],
      [{ ...good, account: noPeak }, 'The saved books have no "peak".'],
      [
        { ...good, ledger: { [id]: noBooked } },
        'A saved order has no "booked".',
      ],
      [
        { ...good, ledger: { [id]: noMayHaveClosed } },
        'A saved order has no "mayHaveClosed".',
      ],
    ]
    for (const [saved, problem] of cases) {
      await write(saved)
      const reading = await readBotState(store, owner)
      expect(reading.saved).toBe(null)
      expect(reading.problem).toContain(problem)
      expect(reading.problem).toContain(
        "The bot does not trade on books it cannot read."
      )
      // Nobody gets a lease on such books, so nobody trades on them.
      const answer = await takeBotLease(
        store,
        owner,
        shift("b"),
        NOW + LEASE_MS,
        LEASE_MS,
        fresh
      )
      expect(answer).toMatchObject({ kind: "unreadable" })
      // And they are left as they were, for the owner to look at.
      const kept = await store.read("bot/owner/state.json")
      expect(new TextDecoder().decode(kept?.body)).toBe(JSON.stringify(saved))
    }
  })

  describe("of a run that trades several strategies", () => {
    const good = (): BotSaved => {
      const books = busy()
      const legs = [
        {
          id: "btc",
          rule: RULE,
          markets: [{ series: "TEST15", share: 0.5 }],
          checksum: "r1-0123456789abcdef0123456789ab",
          behaviour: "r2-0123456789abcdef0123456789ab",
        },
        {
          id: "eth",
          rule: RULE,
          markets: [
            { series: "OTHER15", share: 1 },
            { series: "THIRD15", share: 0.25, grows: true as const },
          ],
          checksum: "r1-1123456789abcdef0123456789ab",
          behaviour: "r2-1123456789abcdef0123456789ab",
          tenths: "r3-1123456789abcdef0123456789ab",
        },
      ]
      return {
        ...books,
        run: books.run && { ...books.run, legs },
        // Each strategy remembers a market under its own name.
        rules: { [`btc|${TICKER}`]: NEW_RULE_STATE },
        lease,
      }
    }

    it("comes back with every strategy, its series, and its shares", async () => {
      const saved = good()
      const etag = await replaceBotState(store, owner, saved, null)
      expect(await readBotState(store, owner)).toEqual({
        saved,
        etag,
        problem: null,
      })
    })

    it("is refused when a strategy is damaged", async () => {
      const saved = good()
      const [first, second] = saved.run?.legs ?? []
      const damaged: unknown[] = [
        "btc",
        [{ ...first, id: "Not a name" }, second],
        [{ ...first, checksum: "abc" }, second],
        [{ ...first, behaviour: undefined }, second],
        [first, { ...second, tenths: "abc" }],
        [{ ...first, markets: [{ series: "TEST15" }] }, second],
        [
          { ...first, markets: [{ series: "TEST15", share: 1, grows: false }] },
          second,
        ],
        [{ ...first, rule: { ...RULE, market: "?" } }, second],
        [first, {}],
      ]
      for (const legs of damaged) {
        await write({ ...saved, run: { ...saved.run, legs } })
        const reading = await readBotState(store, owner)
        expect(reading.saved, JSON.stringify(legs)).toBe(null)
        expect(reading.problem).not.toBe(null)
      }
    })

    it("is refused without the advice to move it away when a newer version wrote one of the strategies", async () => {
      const saved = good()
      const legs = saved.run?.legs?.map((leg, index) =>
        index === 1
          ? { ...leg, rule: { ...leg.rule, schemaVersion: 1_000 } }
          : leg
      )
      await write({ ...saved, run: { ...saved.run, legs } })
      const { saved: read, problem } = await readBotState(store, owner)
      expect(read).toBe(null)
      expect(problem).toContain("written by a newer version")
      expect(problem).not.toContain("move it away")
    })
  })

  it("is refused without the advice to move it away when a newer version wrote it", async () => {
    const good: BotSaved = { ...busy(), lease }
    const run = good.run && {
      ...good.run,
      rule: { ...good.run.rule, schemaVersion: 1_000 },
    }
    await write({ ...good, run })
    const { saved, problem } = await readBotState(store, owner)
    expect(saved).toBe(null)
    expect(problem).toContain("written by a newer version")
    expect(problem).not.toContain("move it away")
  })

  it("is refused when it is damaged in any other way", async () => {
    const good: BotSaved = { ...busy(), lease }
    const damaged: unknown[] = [
      "not json at all",
      [],
      { ...good, version: 2 },
      { ...good, mode: "real" },
      { ...good, account: { ...good.account, cash: 1.5 } },
      { ...good, run: { ...good.run, checksum: "abc" } },
      { ...good, lease: { ...lease, leaseUntil: "soon" } },
      { ...good, signals: { ...good.signals, head: { seq: 1, hash: "x" } } },
    ]
    for (const saved of damaged) {
      await write(saved)
      const reading = await readBotState(store, owner)
      expect(reading.saved).toBe(null)
      expect(reading.problem).not.toBe(null)
    }
  })

  it("is never saved in a shape that could not be read back", async () => {
    const good: BotSaved = { ...busy(), lease }
    const bad = { ...good, account: { ...good.account, cash: Number.NaN } }
    await expect(replaceBotState(store, owner, bad, null)).rejects.toThrow(
      "Refused to save"
    )
    expect(await store.read("bot/owner/state.json")).toBe(null)
  })
})
