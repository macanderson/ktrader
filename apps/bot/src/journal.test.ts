/**
 * The whole way with a journal, against the stand-in exchange on this computer: an
 * order leaves while the shared store does not answer, the process dies, and the
 * next one knows the order, on the same disk and without it.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Order, OrderRequest } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { openOrders } from "@ktrader/core/risk/order-machine"
import type { DocumentStore, JournalStore } from "@ktrader/db"
import {
  botFolder,
  checkSignalLog,
  journalFiles,
  journalStore,
  readBotState,
} from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { ConfigError } from "./config"
import { guarded, openJournal } from "./journal"
import { bookRecovery, kalshiBookkeeper } from "./journal-recovery"
import { heldByBot } from "./legs"
import type { Log } from "./log"
import { openRestartPlace } from "./restart-place"
import type { RestartPlace } from "./restart-place"
import {
  A,
  B,
  later,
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
  // A save that still runs can put a file into the folder while it goes: ENOTEMPTY. Node then tries again.
  await rm(folder, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 20,
  })
})

const LEASE_MS = 90_000
/** The one of `packages/db/src/journal-store.ts`, and the 35 seconds of docs/restore.md. */
const ROOM_MS = 35_000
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

/** `TAKE` that sells once the bid is 5 cents below what it paid. */
const WITH_STOP = { ...TAKE, exit: { ...TAKE.exit, stop: 5 } }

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
  /** Processes whose saves the shared store does not take while they are in here. The others go on. */
  const cutOff = new Set<string>()
  const storeOf = (holder: string): DocumentStore => ({
    ...store,
    async compareAndSwap(name, body, expected) {
      while (cutOff.has(holder)) await later(5)
      return store.compareAndSwap(name, body, expected)
    },
  })
  /** What each process handed to its gateway, past every check. */
  const sent: [holder: string, ticker: string][] = []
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
    sent,
    cutOff,
    /** What a process does that a service starts in this place, before it looks for the first time. */
    enter: async (
      place: string,
      holder: string,
      disk: string
    ): Promise<RestartPlace | null> => {
      const env = { BOT_PLACE: place, BOT_JOURNAL_DIR: join(folder, disk) }
      await mkdir(env.BOT_JOURNAL_DIR, { recursive: true })
      return openRestartPlace(env, holder, log)
    },
    start: (
      holder: string,
      disk: string,
      place: RestartPlace | null = null
    ): { trader: Trader; journal: JournalStore } => {
      const journal = journalOn(disk, storeOf(holder))
      const open = desk.openFor(holder)
      const trader = desk.trader(holder, {
        store: journal,
        timing: TIMING,
        ranBefore: place?.ranBefore,
        open(...about) {
          const venue = open(...about)
          const { gateway } = venue
          const send = gateway.place.bind(gateway)
          gateway.place = (request) => {
            sent.push([holder, request.ticker])
            return send(request)
          }
          return guarded(venue, {
            mayOpen: () => journal.mayOpen(desk.owner),
            mayClose: () => journal.mayClose(desk.owner),
            isLatest: place?.isLatest,
            now: desk.clock.now,
          })
        },
      })
      return { trader, journal }
    },
  }
}

/** Armed and ready, and the first price worth a trade comes once the shared store has stopped answering. */
async function tradedInTheDark(side: "demo" | "real", place?: string) {
  const all = await journalDesk(side)
  const { desk } = all
  desk.show(A, 45, 85)
  const { trader } = all.start(
    "a",
    "first",
    place === undefined ? null : await all.enter(place, "a", "first")
  )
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

/** From now on the desk does not wait for this process, which can stand still over its store. A process of its own holds up no other. */
function onItsOwn<P extends { trader: Trader }>(process: P): P {
  const { trader } = process
  const look = trader.look.bind(trader)
  trader.look = (now) => {
    void look(now)
    return Promise.resolve()
  }
  return process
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

    it("dies, and the next one in its place goes on at once with the books of this disk", async () => {
      const { desk, enter, start, said } = await tradedInTheDark(side, "x")
      const { now } = desk.clock
      const [diedTs, place] = [now(), await enter("x", "b", "first")]
      const { trader } = start("b", "first", place)
      await expectNothingLost(desk, trader)
      expect(said).toEqual([])
      // The lease of the dead one would have lasted much longer.
      expect(now() - diedTs).toBeLessThan(LEASE_MS / 2)
    })

    it("dies, and one in another place on the same disk waits until the lease ends", async () => {
      const { desk, enter, start } = await tradedInTheDark(side, "x")
      const { trader } = start("b", "first", await enter("y", "b", "first"))
      await desk.pass(300)
      desk.clock.jump(LEASE_MS / 2)
      await desk.pass(300)
      expect(trader.isHolding).toBe(false)
      desk.clock.jump(LEASE_MS / 2)
      await expectNothingLost(desk, trader)
    })

    it("sends nothing any more once another one runs in its place, though it still runs and nobody told it", async () => {
      const all = await journalDesk(side)
      const { desk, enter, start, sent, cutOff } = all
      for (const ticker of [A, B]) desk.show(ticker, 45, 85)
      const a = onItsOwn(start("a", "first", await enter("x", "a", "first")))
      await desk.arm(TAKE, side === "real" ? { money: TWO } : {})
      await desk.until(async () => {
        expect((await desk.status())?.state).toBe("running")
      })
      // The store does not answer it from now on. It holds a lease for a minute and more, and trades on.
      cutOff.add("a")
      desk.show(A, 45, 47)
      await desk.until(() => {
        expect(desk.held(A)).toBe(2 * CONTRACT)
      })
      expect(sent).toEqual([["a", A]])

      // The service starts another one, and has not ended the first. Both see the same price, the first one before the other has the lease.
      const place = await enter("x", "b", "first")
      expect(a.journal.mayOpen(desk.owner)).toBe(true)
      desk.show(B, 45, 47)
      // The other one takes an order without an answer for one that can have left, and waits
      // for a minute. So the refusal has to be in the books before it reads them.
      await desk.until(() => {
        const { ledger = {} } = a.trader.state ?? {}
        const orders = Object.values(ledger).map(({ order }) => order)
        expect(orders).toContainEqual(
          expect.objectContaining({ ticker: B, status: "rejected" })
        )
      })
      expect(sent).toEqual([["a", A]])
      const b = onItsOwn(start("b", "first", place))
      await desk.until(() => {
        expect(desk.held(B)).toBe(2 * CONTRACT)
      })
      expect(sent).toEqual([
        ["a", A],
        ["b", B],
      ])
      // What the first one bought is in the books of the other one.
      expect(positionOf(b.trader, A)).toBe(2 * CONTRACT)
      expect(b.trader.state?.byHand).toEqual({})

      // The store answers the first one again. It hears that it has lost the lease, and never takes it back from one that runs.
      cutOff.clear()
      const c = onItsOwn(start("c", "first", await enter("y", "c", "first")))
      for (let i = 0; i < 4; i++) {
        desk.clock.jump(LEASE_MS / 3)
        await desk.pass(400)
      }
      expect(b.trader.isHolding).toBe(true)
      expect([a.trader.isHolding, c.trader.isHolding]).toEqual([false, false])
      expect(sent).toHaveLength(2)
      expect(desk.created()).toHaveLength(2)
    })
  }
)

describe.each(["demo", "real"] as const)(
  "a process that runs while the shared store is away (%s)",
  (side) => {
    it("opens nothing once its lease is not confirmed any more, and goes on by itself with the same run", async () => {
      const { desk, start, sent, cutOff } = await journalDesk(side)
      desk.show(A, 45, 85)
      const { trader, journal } = onItsOwn(start("a", "first"))
      await desk.arm(TAKE, side === "real" ? { money: TWO } : {})
      await desk.until(async () => {
        expect((await desk.status())?.state).toBe("running")
      })
      const run = trader.state?.run?.id
      cutOff.add("a")
      desk.clock.jump(LEASE_MS)
      expect(journal.mayOpen(desk.owner)).toBe(false)
      expect(journal.mayClose(desk.owner)).toBe(false)
      desk.show(A, 45, 47)
      await desk.pass(400)
      expect(sent).toEqual([])

      cutOff.clear()
      await desk.until(() => {
        expect(desk.held(A)).toBe(2 * CONTRACT)
      })
      expect(trader.state?.run?.id).toBe(run)
    })

    it("sells at its stop until 35 seconds of the lease are left, and after that sends nothing until the store answers", async () => {
      const sell = async (leftMs: number) => {
        const { desk, start, sent, cutOff } = await journalDesk(side)
        desk.show(A, 45, 47)
        const { journal } = onItsOwn(start("a", String(leftMs)))
        await desk.arm(WITH_STOP, side === "real" ? { money: TWO } : {})
        await desk.until(() => {
          expect(desk.held(A)).toBe(2 * CONTRACT)
        })
        await desk.pass(200)
        cutOff.add("a")
        desk.clock.jump(LEASE_MS - leftMs)
        // The gateway alone would still let a sale through.
        expect(journal.mayClose(desk.owner)).toBe(true)
        desk.show(A, 38, 40)
        return { desk, sent, cutOff }
      }
      const early = await sell(ROOM_MS + 10_000)
      await early.desk.until(() => {
        expect(early.desk.held(A)).toBe(0)
      })

      const late = await sell(ROOM_MS - 5_000)
      await late.desk.pass(600)
      expect(late.sent).toHaveLength(1)
      expect(late.desk.held(A)).toBe(2 * CONTRACT)
      late.cutOff.clear()
      await late.desk.until(() => {
        expect(late.desk.held(A)).toBe(0)
      })
    })

    it("knows what it holds when somebody removed its books, and writes them back", async () => {
      const { desk, start } = await journalDesk(side)
      desk.show(A, 45, 85)
      const { trader } = onItsOwn(start("a", "first"))
      await desk.arm(TAKE, side === "real" ? { money: TWO } : {})
      desk.show(A, 45, 47)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(2 * CONTRACT)
      })
      const run = trader.state?.run?.id
      const books = `${botFolder(desk.owner)}state.json`
      await desk.store.remove([books])
      await desk.until(async () => {
        expect(await desk.store.read(books)).not.toBe(null)
      })
      const { saved } = await readBotState(desk.store, desk.owner)
      expect(saved?.run?.id).toBe(run)
      expect(saved?.account.positions[A]?.qty).toBe(2 * CONTRACT)
      await desk.pass(400)
      expect(trader.isHolding).toBe(true)
      expect(trader.state?.run?.id).toBe(run)
      expect(desk.created()).toHaveLength(1)
    })

    it("goes on with the same books and a new signal log when somebody removed both", async () => {
      const { desk, start } = await journalDesk(side)
      for (const ticker of [A, B]) desk.show(ticker, 45, 85)
      const { trader } = onItsOwn(start("a", "first"))
      await desk.arm(TAKE, side === "real" ? { money: TWO } : {})
      desk.show(A, 45, 47)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(2 * CONTRACT)
      })
      await desk.pass(200)
      const run = trader.state?.run?.id
      const folderOf = botFolder(desk.owner)
      const { documents } = await desk.store.list(`${folderOf}signals/`)
      expect(documents).not.toEqual([])
      await desk.store.remove([
        `${folderOf}state.json`,
        ...documents.map(({ name }) => name),
      ])
      desk.show(B, 45, 47)
      await desk.until(async () => {
        expect(positionOf(trader, B)).toBe(2 * CONTRACT)
        const { saved } = await readBotState(desk.store, desk.owner)
        expect(saved?.account.positions[A]?.qty).toBe(2 * CONTRACT)
        const head = trader.state?.signals.head
        expect(head?.seq).toBeGreaterThan(0)
        expect(
          await checkSignalLog(desk.store, desk.owner, head)
        ).toMatchObject({ ok: true })
      })
      expect(trader.state?.run?.id).toBe(run)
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

  it.each(["ENOSPC", "EROFS", "EIO"])(
    "does not keep the bot from starting while its disk fails with %s: the books go to the Blob store at once",
    async (code) => {
      const { store, clock, owner } = await setUp()
      const files = journalFiles(folder)
      const said: string[] = []
      let isBroken = true
      const journal = await openJournal(
        { BOT_JOURNAL_DIR: folder },
        {
          remote: store,
          now: clock.now,
          log: (_level, _message, { event }) => void said.push(event),
          files: {
            ...files,
            write: (name, text) =>
              isBroken
                ? Promise.reject(Object.assign(new Error(code), { code }))
                : files.write(name, text),
          },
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
      const { body } = (await store.read(name))!
      expect(new TextDecoder().decode(body)).toContain(`"holder":"a"`)
      expect(said).toEqual(["journal_disk_failed"])
      isBroken = false
      await journal?.compareAndSwap(name, books, etag ?? null)
      expect(said).toEqual(["journal_disk_failed", "journal_disk_back"])
    }
  )
})
