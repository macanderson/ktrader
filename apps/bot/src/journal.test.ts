/**
 * The whole way with a journal, against the stand-in exchange on this computer: an
 * order leaves while the shared store does not answer, the process dies, and the
 * next one knows the order, on the same disk and without it.
 */
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Order, OrderRequest } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { openOrders } from "@ktrader/core/risk/order-machine"
import type { DocumentStore, JournalStore } from "@ktrader/db"
import { checkSignalLog, journalStore } from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { ConfigError } from "./config"
import { guarded, openJournal } from "./journal"
import { bookRecovery, kalshiBookkeeper } from "./journal-recovery"
import { heldByBot } from "./legs"
import type { Log } from "./log"
import {
  A,
  positionOf,
  setUp,
  stopAll,
  TAKE,
  TEN_CONTRACTS,
} from "./testing/exchange-desk"
import type { Trader, Venue } from "./trader"

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "bot-journal-"))
})
afterEach(async () => {
  await stopAll()
  await rm(folder, { recursive: true, force: true })
})

const LEASE_MS = 90_000
const TIMING = {
  controlMs: 20,
  storeWaitMs: 1,
  heartbeatMs: 300,
  leaseMs: LEASE_MS,
  leaseRetryMs: 30,
  doubtMs: 1e9,
  venueRetryMs: 50,
}

const TWO = {
  ...TEN_CONTRACTS,
  sizing: { kind: "contracts" as const, contracts: 2 },
}

type Desk = Awaited<ReturnType<typeof setUp>>

/** The desk with a shared store whose door for the books can be shut, and processes with a disk. */
async function journalDesk(side: "demo" | "real") {
  const desk = await setUp(side)
  const { store } = desk
  const swap = store.compareAndSwap.bind(store)
  let isShut = false
  let shutOut = 0
  store.compareAndSwap = (name, body, expected) => {
    if (!isShut || !/state\.json$|signals\/\d+\.jsonl$/.test(name))
      return swap(name, body, expected)
    shutOut += 1
    return new Promise(() => undefined)
  }
  let isSilent = false
  const said: string[] = []
  const log: Log = (_level, message) => void said.push(message)
  const journalOn = (disk: string, remote: DocumentStore = store) =>
    journalStore({
      remote,
      folder: join(folder, disk),
      now: desk.clock.now,
      retryMs: 5,
      recover: bookRecovery({
        log,
        bookkeeper: () =>
          Promise.resolve(
            isSilent
              ? "The exchange does not answer."
              : kalshiBookkeeper(
                  desk.exchange.credentials,
                  desk.exchange.hosts,
                  desk.clock.now,
                  undefined
                )
          ),
      }),
    })
  return {
    desk,
    said,
    get shutOut() {
      return shutOut
    },
    shut: (is: boolean) => {
      isShut = is
    },
    /** Whether the exchange can be asked what was sent. */
    silence: (is: boolean) => {
      isSilent = is
    },
    start: (
      holder: string,
      disk: string
    ): { trader: Trader; journal: JournalStore } => {
      const journal = journalOn(disk)
      const open = desk.openFor(holder)
      const trader = desk.trader(holder, {
        store: journal,
        timing: TIMING,
        open: (...about) =>
          guarded(open(...about), {
            mayOpen: () => journal.mayOpen(desk.owner),
            mayClose: () => journal.mayClose(desk.owner),
            now: desk.clock.now,
          }),
      })
      return { trader, journal }
    },
  }
}

/** Armed and ready, and the first price worth a trade comes once the shared store has stopped answering. */
async function tradedInTheDark(side: "demo" | "real") {
  const all = await journalDesk(side)
  const { desk } = all
  desk.show(A, 45, 85)
  const { trader } = all.start("a", "first")
  // Two contracts with real money too, where the money's size goes before the rule's.
  await desk.arm(TAKE, side === "real" ? { money: TWO } : {})
  await desk.until(async () => {
    expect((await desk.status())?.state).toBe("running")
  })
  await desk.pass(100)
  expect(desk.created()).toEqual([])
  all.shut(true)
  desk.show(A, 45, 47)
  await desk.until(() => {
    expect(desk.created()).toHaveLength(1)
    expect(desk.held(A)).toBe(2 * CONTRACT)
  })
  // The copies were tried, and none was answered.
  expect(all.shutOut).toBeGreaterThan(0)
  desk.kill(trader)
  all.shut(false)
  return all
}

/** The next process knows the order, books what it bought, and never sends it or its like again. */
async function expectNothingLost(desk: Desk, next: Trader): Promise<void> {
  await desk.until(() => {
    expect(next.isHolding).toBe(true)
    expect(positionOf(next, A)).toBe(2 * CONTRACT)
    expect(openOrders(next.state?.ledger ?? {})).toEqual([])
  })
  // Only a process that trades could send it again.
  await desk.until(async () => {
    expect((await desk.status())?.state).toBe("running")
  })
  desk.show(A, 45, 47)
  await desk.pass(400)
  expect(desk.created()).toHaveLength(1)
  expect(desk.held(A)).toBe(2 * CONTRACT)
  // The bot sells only what its own orders bought, so the lost order has to count as one.
  expect(heldByBot(next.state!.shares, A).qty).toBe(2 * CONTRACT)
  expect(next.state?.byHand).toEqual({})
  expect(next.state?.account.cash).toBe(desk.exchange.floor.account(0).cash)
  await desk.until(async () => {
    expect(await checkSignalLog(desk.store, desk.owner)).toMatchObject({
      ok: true,
    })
  })
}

describe.each(["demo", "real"] as const)(
  "a process with a journal (%s)",
  (side) => {
    it("sends an order while the shared store does not answer, dies, and the next one on this disk knows it", async () => {
      const { desk, start, said } = await tradedInTheDark(side)
      desk.clock.jump(LEASE_MS + 1_000)
      const { trader } = start("b", "first")
      await expectNothingLost(desk, trader)
      // Nobody had to ask the exchange for lost orders.
      expect(said).toEqual([])
    })

    it("dies together with its disk, and the next one asks the exchange before it takes the lease", async () => {
      const { desk, start, said, silence } = await tradedInTheDark(side)
      desk.clock.jump(LEASE_MS + 1_000)
      // At first the exchange does not say.
      silence(true)
      const { trader } = start("b", "second")
      await desk.pass(100)
      expect(trader.isHolding).toBe(false)
      silence(false)
      await expectNothingLost(desk, trader)
      expect(said).toEqual([expect.stringContaining("1 were missing")])
    })
  }
)

describe("the last look at the lease", () => {
  const request: OrderRequest = {
    clientId: "r-A-1",
    ticker: A,
    book: "bid",
    price: 4_700,
    qty: CONTRACT,
    tif: "ioc",
    postOnly: false,
    reduceOnly: false,
    expiresTs: null,
    reason: "A test.",
  }

  it("opens with room on the lease, and closes only while the lease holds", async () => {
    const sent: string[] = []
    const gateway = {
      place(one: OrderRequest): Promise<Order> {
        sent.push(one.clientId)
        return Promise.reject(new Error("Not part of this test."))
      },
      renew: () => Promise.resolve(),
    } as unknown as Venue["gateway"]
    let mayOpen = false
    let mayClose = false
    const venue = guarded(
      { gateway },
      { mayOpen: () => mayOpen, mayClose: () => mayClose, now: () => 5 }
    )
    const closing = { ...request, clientId: "r-A-2", reduceOnly: true }
    const refused = {
      status: "rejected",
      filledQty: 0,
      error: expect.stringContaining("has not confirmed") as string,
    }
    expect(await venue.gateway.place(request)).toMatchObject(refused)
    // A lease that ran out: somebody else may hold the books by now.
    expect(await venue.gateway.place(closing)).toMatchObject(refused)
    expect(sent).toEqual([])
    mayClose = true
    await expect(venue.gateway.place(closing)).rejects.toThrow()
    mayOpen = true
    await expect(venue.gateway.place(request)).rejects.toThrow()
    expect(sent).toEqual(["r-A-2", "r-A-1"])
  })
})

describe("renewing an order", () => {
  it("is refused without a confirmed lease", async () => {
    const renewed: number[] = []
    const gateway = {
      place: () => Promise.reject(new Error("Not part of this test.")),
      renew: (_order: unknown, expiresTs: number) => {
        renewed.push(expiresTs)
        return Promise.resolve()
      },
    } as unknown as Venue["gateway"]
    let mayOpen = false
    const venue = guarded(
      { gateway },
      { mayOpen: () => mayOpen, mayClose: () => true, now: () => 5 }
    )
    const order = {} as Order
    await expect(venue.gateway.renew(order, 7)).rejects.toThrow(
      "has not confirmed"
    )
    mayOpen = true
    await venue.gateway.renew(order, 8)
    expect(renewed).toEqual([8])
  })
})

describe("what the journal says", () => {
  it("tells once that the books are not copied, and once that they are again", async () => {
    const { store, clock, owner } = await setUp()
    const said: string[] = []
    let isDown = false
    const swap = store.compareAndSwap.bind(store)
    store.compareAndSwap = (name, body, expected) =>
      isDown
        ? Promise.reject(new Error("No answer."))
        : swap(name, body, expected)
    const journal = await openJournal(
      { BOT_JOURNAL_DIR: folder },
      {
        remote: store,
        now: clock.now,
        retryMs: 5,
        log: (_level, _message, { event }) => void said.push(event),
      }
    )
    const name = `bot/${owner.userId}/state.json`
    const books = JSON.stringify({
      lease: { holder: "a", leaseUntil: clock.now() + LEASE_MS },
      mode: "paper",
      run: null,
      signals: { head: { seq: 0, hash: "none" }, outbox: [] },
    })
    const etag = await journal?.compareAndSwap(name, books, null)
    isDown = true
    await journal?.compareAndSwap(name, books, etag ?? null)
    await new Promise((done) => setTimeout(done, 40))
    isDown = false
    await new Promise((done) => setTimeout(done, 40))
    expect(said).toEqual(["books_not_copied", "books_copied"])
  })
})

describe("BOT_JOURNAL_DIR", () => {
  const options = async () => {
    const { store, clock } = await setUp()
    return { remote: store, now: clock.now, log: () => undefined }
  }

  it("is off when it is not set", async () => {
    expect(await openJournal({}, await options())).toBeNull()
    expect(
      await openJournal({ BOT_JOURNAL_DIR: " " }, await options())
    ).toBeNull()
  })

  it("has to be a folder that the bot can write to", async () => {
    const about = await options()
    await expect(
      openJournal({ BOT_JOURNAL_DIR: "some/where" }, about)
    ).rejects.toThrow(ConfigError)
    await expect(
      openJournal({ BOT_JOURNAL_DIR: "/dev/null/journal" }, about)
    ).rejects.toThrow("cannot write to the folder")
    const good = join(folder, "new")
    expect(await openJournal({ BOT_JOURNAL_DIR: good }, about)).not.toBeNull()
  })
})
