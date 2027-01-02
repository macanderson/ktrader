/** The bot's books on the local disk: every place where a process can die, and every way to lose the lease. */
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { SignalEntry, SignalHead, SignalLine } from "@ktrader/core"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { carryOut, planRestore } from "../scripts/restore-documents"
import { type DocumentStore, memoryStore } from "./blob"
import {
  appendSignals,
  chainSignal,
  checkSignalLog,
  type LogTail,
  NO_SIGNALS,
  readSignals,
  SEGMENT,
  SignalConflict,
} from "./bot-signals"
import { type JournalFiles, journalFiles } from "./journal-files"
import {
  type JournalOptions,
  type JournalStore,
  journalStore,
  type LostJournal,
  ROOM_MS,
  FIRST_MOVE_MS,
} from "./journal-store"
import { botFolder, type BotOwner } from "./bot-owner"
import { s3Documents } from "./s3-documents"
import { type FakeS3, fakeS3 } from "./testing/fake-s3"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const STATE = "bot/owner/state.json"
const LEASE_MS = 90_000

let folder: string
let now: number
let remote: Remote
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "journal-"))
  now = 1_800_000_000_000
  remote = slowStore()
})
// A save that still runs can put a file into the folder while it goes: ENOTEMPTY. Node then tries again.
afterEach(() =>
  rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
)

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const text = (body: Uint8Array): string => new TextDecoder().decode(body)

/** The shared store, with a door that a test can close: then nothing is answered. */
interface Remote {
  store: DocumentStore
  /** The documents behind the door. A new door to them has none of this one's trouble. */
  base: DocumentStore
  /** What reached it, in order. */
  trail: string[]
  /** Nothing is answered from now on, until the function that comes back is called. */
  hold(): () => void
  /** Every call fails, before or after it did its work. */
  trouble: "none" | "before" | "after"
}

function slowStore(store: DocumentStore = memoryStore()): Remote {
  let door = Promise.resolve()
  const made: Remote = {
    base: store,
    store: {
      ...store,
      async compareAndSwap(name, body, expected) {
        await door
        if (made.trouble === "before") throw new Error("No answer.")
        const etag = await store.compareAndSwap(name, body, expected)
        if (etag !== null) made.trail.push(name)
        if (made.trouble === "after") throw new Error("The answer got lost.")
        return etag
      },
      async read(name) {
        await door
        if (made.trouble !== "none") throw new Error("No answer.")
        return store.read(name)
      },
    },
    trail: [],
    trouble: "none",
    hold() {
      let open = (): void => undefined
      door = new Promise((done) => {
        open = done
      })
      return open
    },
  }
  return made
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
}

const line = (n: number): SignalLine => ({
  kind: "order",
  ts: 1_800_000_000_000 + n,
  signal: 1,
  clientId: `r1-TEST-${n}`,
  status: "filled",
  filledQty: 100,
  error: null,
})

/** What a trader does with the store, without the trading: it saves its books and adds the lines to the log. */
class Process {
  etag: string | null = null
  tail: LogTail = { last: null }
  head: SignalHead = NO_SIGNALS
  outbox: SignalEntry[] = []
  orders: string[] = []
  run = "r1"
  signalBreak: object | null = null

  constructor(
    readonly store: JournalStore,
    readonly holder: string,
    readonly whose: BotOwner = owner
  ) {}

  private get state(): string {
    return `${botFolder(this.whose)}state.json`
  }

  body(leaseUntil = now + LEASE_MS): string {
    return JSON.stringify({
      version: 1,
      lease: { holder: this.holder, startedTs: 1, endsTs: null, leaseUntil },
      mode: "live",
      run: { id: this.run },
      groups: ["g1"],
      signalBreak: this.signalBreak,
      signals: { head: this.head, outbox: this.outbox },
      orders: this.orders,
    })
  }

  /** Takes the lease as `takeBotLease` does. False while somebody else holds it. */
  async take(isGivenUp = false): Promise<boolean> {
    const found = await this.store.read(this.state)
    if (found) {
      const saved = JSON.parse(text(found.body)) as {
        lease: { holder: string; leaseUntil: number }
        signals: { head: SignalHead; outbox: SignalEntry[] }
        orders: string[]
        journal?: unknown
      }
      expect(saved.journal).toBeUndefined()
      const { holder, leaseUntil } = saved.lease
      if (holder !== this.holder && leaseUntil > now && !isGivenUp) return false
      this.head = saved.signals.head
      this.outbox = saved.signals.outbox
      this.orders = saved.orders
    }
    this.etag = await this.store.compareAndSwap(
      this.state,
      this.body(),
      found?.etag ?? null
    )
    return this.etag !== null
  }

  async save(leaseUntil?: number): Promise<boolean> {
    const etag = await this.store.compareAndSwap(
      this.state,
      this.body(leaseUntil),
      this.etag
    )
    if (etag !== null) this.etag = etag
    return etag !== null
  }

  decide(n: number): void {
    const entry = chainSignal(this.head, line(n))
    this.head = { seq: entry.seq, hash: entry.hash }
    this.outbox = [...this.outbox, entry]
    this.orders = [...this.orders, `order-${n}`]
  }

  async log(): Promise<void> {
    await appendSignals(this.store, this.whose, this.outbox, this.tail)
    this.outbox = []
  }

  /** One whole decision: saved, then logged. After it the order may leave. */
  async order(n: number): Promise<void> {
    this.decide(n)
    expect(await this.save()).toBe(true)
    await this.log()
  }
}

const start = (
  holder: string,
  options: Partial<JournalOptions> = {}
): Process =>
  new Process(
    journalStore({
      remote: remote.store,
      folder,
      now: () => now,
      retryMs: 1,
      ...options,
    }),
    holder
  )

const stored = async (): Promise<{
  orders: string[]
  lease: { holder: string; leaseUntil: number }
  journal: { holder: string; seq: number }
}> => {
  const found = await remote.store.read(STATE)
  if (!found) throw new Error("There are no books.")
  return JSON.parse(text(found.body)) as Awaited<ReturnType<typeof stored>>
}

/** The disk, until the moment it stops working. */
function failingFiles(): JournalFiles & {
  fails: "no" | "dies before" | "dies after" | "full"
  /** Resolves when a process has died at the disk. */
  died: Promise<void>
} {
  const files = journalFiles(folder)
  let die = (): void => undefined
  /** A process that died never goes on. */
  const never = (): Promise<never> => {
    die()
    return new Promise(() => undefined)
  }
  const made = {
    ...files,
    fails: "no" as "no" | "dies before" | "dies after" | "full",
    died: new Promise<void>((done) => {
      die = done
    }),
    async write(name: string, body: string) {
      if (made.fails === "full") throw new Error("No space left on device.")
      if (made.fails === "dies before") return never()
      await files.write(name, body)
      if (made.fails === "dies after") return never()
    },
  }
  return made
}

describe("a save", () => {
  it("does not wait for the shared store, and the copy follows in order", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    remote.trail.length = 0
    const open = remote.hold()
    // Nothing is answered in the meantime, so this would never end if it waited.
    await bot.order(1)
    await bot.order(2)
    expect(remote.trail).toEqual([])
    open()
    await settle()
    const log = "bot/owner/signals/0000000001.jsonl"
    expect(remote.trail[0]).toBe(STATE)
    expect(remote.trail).toContain(log)
    expect((await stored()).orders).toEqual(["order-1", "order-2"])
    const lines = await readSignals(remote.store, owner)
    expect(lines.map(({ seq }) => seq)).toEqual([1, 2])
  })

  it("leaves books in the shared store that anybody could go on with, after every single copy", async () => {
    const bot = start("a")
    await bot.take()
    const swap = remote.store.compareAndSwap.bind(remote.store)
    let copies = 0
    // Not `expect` in there: the journal takes what it throws for a failed copy and tries again.
    const wrong: string[] = []
    remote.store.compareAndSwap = async (name, body, expected) => {
      const etag = await swap(name, body, expected)
      copies += 1
      const { signals } = (await stored()) as unknown as {
        signals: { head: SignalHead; outbox: SignalEntry[] }
      }
      const lines = await readSignals(remote.store, owner)
      const last = lines.at(-1)?.seq ?? 0
      // No line that the books do not know, and none that is in neither place.
      if (last > signals.head.seq)
        wrong.push(`line ${last} is ahead of the books at ${signals.head.seq}`)
      const first = signals.outbox[0]?.seq ?? signals.head.seq + 1
      if (first > last + 1)
        wrong.push(`lines ${last + 1} to ${first - 1} are in neither place`)
      return etag
    }
    for (let n = 1; n <= 30; n++) {
      await bot.order(n)
      if (n % 3 === 0) await settle()
    }
    await settle()
    expect(copies).toBeGreaterThan(10)
    expect(wrong).toEqual([])
    expect(await checkSignalLog(remote.store, owner, bot.head)).toMatchObject({
      ok: true,
    })
  })

  it("goes on in the next file of the log without asking the shared store", async () => {
    const bot = start("a")
    await bot.take()
    for (let n = 1; n < SEGMENT; n++) bot.decide(n)
    await bot.save()
    await bot.log()
    await settle()
    const open = remote.hold()
    await bot.order(SEGMENT)
    await bot.order(SEGMENT + 1)
    open()
    await settle()
    const lines = await readSignals(remote.store, owner)
    expect(lines).toHaveLength(SEGMENT + 1)
  })

  it("waits for the shared store when the run changes", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    const open = remote.hold()
    bot.run = "r2"
    let isSaved = false
    const saving = bot.save().then(() => (isSaved = true))
    await settle()
    expect(isSaved).toBe(false)
    open()
    await saving
    expect(await stored()).toMatchObject({ run: { id: "r2" } })
  })

  it("passes everything else straight on", async () => {
    const { store } = start("a")
    await store.write("bot/owner/control.json", "{}")
    expect(await remote.store.read("bot/owner/control.json")).not.toBeNull()
    await remote.store.write("bot/owner/status.json", "{1}")
    expect((await store.read("bot/owner/status.json"))?.body).toEqual(
      bytes("{1}")
    )
    expect(store.kind).toBe(remote.store.kind)
  })
})

describe("several bots in one process", () => {
  const eth: BotOwner = { ...owner, side: "real", botId: "b00001" }
  const sol: BotOwner = { ...owner, side: "real", botId: "b00002" }

  it("have books, a log and a lease of their own on the same disk", async () => {
    const first = start("a")
    const second = new Process(first.store, "a", eth)
    await second.take()
    expect(first.store.mayOpen(eth)).toBe(true)
    for (const other of [owner, { ...owner, side: "real" as const }, sol])
      expect(first.store.mayOpen(other)).toBe(false)
    await first.take()
    await second.order(1)
    await first.order(1)
    await first.order(2)
    await settle()
    expect(await readSignals(remote.store, eth)).toHaveLength(1)
    expect(await readSignals(remote.store, owner)).toHaveLength(2)
    expect(await readdir(join(folder, "bot/owner/bots/b00001"))).toEqual([
      "books.a.json",
    ])
  })

  it("lose a lease alone: the others trade on", async () => {
    const bot = start("a")
    const other = new Process(bot.store, "a", eth)
    await bot.take()
    await other.take()
    await settle()
    const name = `${botFolder(eth)}state.json`
    const saved = await remote.store.read(name)
    await remote.store.write(
      name,
      JSON.stringify({
        ...(JSON.parse(text(saved!.body)) as object),
        lease: { holder: "b", startedTs: 1, endsTs: null, leaseUntil: now + 1 },
      })
    )
    await other.order(1)
    await settle()
    expect(bot.store.mayOpen(eth)).toBe(false)
    expect(bot.store.mayOpen(owner)).toBe(true)
  })

  it("go on from the disk after a process died, each with what it saved last", async () => {
    const bot = start("a")
    const other = new Process(bot.store, "a", eth)
    await other.take()
    await settle()
    // The copy to the shared store never arrives.
    const open = remote.hold()
    await other.order(1)
    now += LEASE_MS + 1
    const next = new Process(
      journalStore({
        remote: slowStore(remote.base).store,
        folder,
        now: () => now,
      }),
      "b",
      eth
    )
    await next.take()
    expect(next.orders).toEqual(["order-1"])
    open()
    await settle()
  })
})

describe("the lease", () => {
  it("allows an order that opens a position only while enough of it is confirmed", async () => {
    const bot = start("a")
    expect(bot.store.mayOpen(owner)).toBe(false)
    await bot.take()
    expect(bot.store.mayOpen(owner)).toBe(true)
    // The other bot of this owner has a lease of its own.
    expect(bot.store.mayOpen({ ...owner, side: "real" })).toBe(false)
    now += LEASE_MS - ROOM_MS
    expect(bot.store.mayOpen(owner)).toBe(true)
    now += 1
    expect(bot.store.mayOpen(owner)).toBe(false)
  })

  it("renewed late: a save waits for the shared store, and fails with it", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    remote.trouble = "before"
    // Enough is left at first.
    await bot.order(1)
    now += LEASE_MS - ROOM_MS + 1
    bot.decide(2)
    await expect(bot.save()).rejects.toThrow("No answer.")
    expect(bot.store.mayOpen(owner)).toBe(false)
    remote.trouble = "none"
    await settle()
    // What the trader does after a save without an answer: it looks what is there.
    bot.etag = (await bot.store.read(STATE))?.etag ?? null
    expect(await bot.save()).toBe(true)
    expect(bot.store.mayOpen(owner)).toBe(true)
    expect((await stored()).orders).toEqual(["order-1", "order-2"])
  })

  it("taken by somebody else: opens nothing at once, and never writes over the other's books", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    // Another machine has taken over, whatever this one believes.
    const theirs = JSON.stringify({
      ...(await stored()),
      lease: { holder: "b", startedTs: 1, endsTs: null, leaseUntil: now + 1 },
      orders: ["theirs"],
    })
    await remote.store.write(STATE, theirs)
    await bot.order(1)
    await settle()
    expect(bot.store.mayOpen(owner)).toBe(false)
    expect((await stored()).orders).toEqual(["theirs"])
    expect(await readSignals(remote.store, owner)).toEqual([])
    // Its next line goes nowhere, and its next save says that the lease is lost.
    bot.decide(2)
    await expect(bot.log()).rejects.toThrow("taken the lease")
    expect(await bot.save()).toBe(false)
    expect(await bot.save()).toBe(false)
    expect((await stored()).orders).toEqual(["theirs"])
  })

  it("goes on when a copy arrived and its answer got lost", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    remote.trouble = "after"
    await bot.order(1)
    await settle()
    remote.trouble = "none"
    await new Promise((done) => setTimeout(done, 20))
    await bot.order(2)
    await settle()
    expect(bot.store.mayOpen(owner)).toBe(true)
    expect((await stored()).orders).toEqual(["order-1", "order-2"])
    expect(await readSignals(remote.store, owner)).toHaveLength(2)
  })

  it("goes on when somebody removed the books: the copy brings them back", async () => {
    const a = start("a")
    await a.take()
    await a.order(1)
    await settle()
    await remote.base.remove([STATE])
    await a.order(2)
    await settle()
    expect(await stored()).toMatchObject({
      orders: ["order-1", "order-2"],
      lease: { holder: "a" },
    })
    expect(a.store.mayOpen(owner)).toBe(true)
    expect(await start("b").take()).toBe(false)
  })

  it("is lost when another process has begun new books after somebody removed them", async () => {
    const a = start("a")
    await a.take()
    await a.order(1)
    await settle()
    await remote.base.remove([STATE])
    const b = start("b", { folder: join(folder, "another disk") })
    expect(await b.take()).toBe(true)
    a.decide(2)
    await a.save()
    await settle()
    expect(a.store.mayOpen(owner)).toBe(false)
    expect(await stored()).toMatchObject({ lease: { holder: "b" } })
  })

  it("is given up only once the shared store has everything", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    const open = remote.hold()
    await bot.order(1)
    let isGone = false
    const leaving = bot.save(0).then(() => (isGone = true))
    await settle()
    expect(isGone).toBe(false)
    open()
    await leaving
    expect(bot.store.mayOpen(owner)).toBe(false)
    expect(await stored()).toMatchObject({
      orders: ["order-1"],
      lease: { leaseUntil: 0 },
    })
    const next = start("b")
    expect(await next.take()).toBe(true)
    expect(next.orders).toEqual(["order-1"])
  })

  it("is not taken from a process that still holds it", async () => {
    const bot = start("a")
    await bot.take()
    await bot.order(1)
    const next = start("b")
    expect(await next.take()).toBe(false)
    now += LEASE_MS + 1
    expect(await next.take()).toBe(true)
    // The first one was only slow. It finds out before it sends anything.
    bot.decide(2)
    expect(await bot.save()).toBe(false)
    expect((await stored()).lease.holder).toBe("b")
  })
})

describe("the death of a process", () => {
  /** The next process on the same disk, once the lease has run out. */
  const nextOnThisDisk = async (): Promise<Process> => {
    now += LEASE_MS + 1
    const next = start("b", {
      recover: () => Promise.reject(new Error("Nobody should ask.")),
    })
    expect(await next.take()).toBe(true)
    return next
  }

  it("before the disk has the save: the order never counted", async () => {
    const files = failingFiles()
    const bot = start("a", { files })
    await bot.take()
    await bot.order(1)
    await settle()
    files.fails = "dies before"
    bot.decide(2)
    void bot.save()
    await files.died
    expect((await nextOnThisDisk()).orders).toEqual(["order-1"])
  })

  it("after the disk has the save, before anything else: the order is known", async () => {
    const files = failingFiles()
    const bot = start("a", { files })
    await bot.take()
    await settle()
    files.fails = "dies after"
    bot.decide(1)
    void bot.save()
    await files.died
    const next = await nextOnThisDisk()
    expect(next.orders).toEqual(["order-1"])
    // Its line is not in the log yet, and the next one adds it.
    expect(next.outbox).toHaveLength(1)
    await next.log()
    await settle()
    expect(await checkSignalLog(remote.store, owner, next.head)).toMatchObject({
      ok: true,
      count: 1,
    })
  })

  it("after the order left, before the copy arrived: the order and its line are known", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    remote.trouble = "before"
    await bot.order(1)
    await bot.order(2)
    // Dead. The shared store never heard of either.
    remote = slowStore(remote.base)
    expect((await stored()).orders).toEqual([])
    const next = await nextOnThisDisk()
    expect(next.orders).toEqual(["order-1", "order-2"])
    expect((await stored()).orders).toEqual(["order-1", "order-2"])
    await next.order(3)
    await settle()
    expect(await checkSignalLog(remote.store, owner, next.head)).toMatchObject({
      ok: true,
      count: 3,
    })
  })

  it("between the copy of the books and the copy of the log: no line is missing or doubled", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    const swap = remote.store.compareAndSwap.bind(remote.store)
    let isDead = false
    remote.store.compareAndSwap = (name, body, expected) =>
      isDead || name !== STATE
        ? Promise.reject(new Error("No answer."))
        : swap(name, body, expected)
    await bot.order(1)
    await settle()
    expect((await stored()).orders).toEqual(["order-1"])
    isDead = true
    await settle()
    remote.store.compareAndSwap = swap
    const next = await nextOnThisDisk()
    await next.log()
    await next.order(2)
    await settle()
    expect(await checkSignalLog(remote.store, owner, next.head)).toMatchObject({
      ok: true,
      count: 2,
    })
  })

  it("while the next one takes the lease: the one after it finds the same books", async () => {
    // The first process dies for good: what it still copies never arrives.
    let isDead = false
    const mortal: DocumentStore = {
      ...remote.store,
      compareAndSwap: (name, body, expected) =>
        isDead
          ? Promise.reject(new Error("No answer."))
          : remote.store.compareAndSwap(name, body, expected),
    }
    const bot = start("a", { remote: mortal })
    await bot.take()
    await settle()
    isDead = true
    await bot.order(1)
    now += LEASE_MS + 1
    for (const trouble of ["before", "after"] as const) {
      remote.trouble = "none"
      const next = start(`b-${trouble}`)
      const found = await next.store.read(STATE)
      expect(text(found?.body ?? bytes(""))).toContain("order-1")
      next.orders = ["order-1"]
      const saved = JSON.parse(text(found?.body ?? bytes("{}"))) as {
        signals: { head: SignalHead; outbox: SignalEntry[] }
      }
      next.head = saved.signals.head
      next.outbox = saved.signals.outbox
      remote.trouble = trouble
      await expect(
        next.store.compareAndSwap(STATE, next.body(), found?.etag ?? null)
      ).rejects.toThrow()
      now += LEASE_MS + 1
    }
    remote.trouble = "none"
    const last = start("c")
    expect(await last.take()).toBe(true)
    expect(last.orders).toEqual(["order-1"])
    expect(last.outbox).toHaveLength(1)
  })

  it("leaves one file on the disk, and the number only goes up", async () => {
    const bot = start("a")
    await bot.take()
    await bot.order(1)
    await settle()
    const before = (await stored()).journal.seq
    const next = await nextOnThisDisk()
    await next.order(2)
    await settle()
    expect((await stored()).journal).toMatchObject({ holder: "b" })
    expect((await stored()).journal.seq).toBeGreaterThan(before)
    expect(await readdir(join(folder, "bot", "owner"))).toEqual([
      "books.b.json",
    ])
  })
})

describe("a machine without the old disk", () => {
  const elsewhere = async (
    recover: JournalOptions["recover"]
  ): Promise<Process> => {
    const other = await mkdtemp(join(folder, "other-"))
    return start("b", { folder: other, recover })
  }

  it("completes the books before it takes the lease", async () => {
    const bot = start("a")
    await bot.take()
    const savedTs = now
    await settle()
    remote.trouble = "before"
    now += 5
    await bot.order(1)
    remote = slowStore(remote.base)
    now += LEASE_MS + 1
    const asked: LostJournal[] = []
    const next = await elsewhere((books, lost) => {
      asked.push(lost)
      const state = JSON.parse(books) as { orders: string[] }
      return Promise.resolve(JSON.stringify({ ...state, orders: ["found"] }))
    })
    expect(await next.take()).toBe(true)
    expect(next.orders).toEqual(["found"])
    expect(asked).toEqual([{ owner, savedTs, leaseUntil: savedTs + LEASE_MS }])
    expect((await stored()).orders).toEqual(["found"])
  })

  it("does not take the lease when nobody can complete the books", async () => {
    const bot = start("a")
    await bot.take()
    now += LEASE_MS + 1
    const next = await elsewhere(() =>
      Promise.reject(new Error("The exchange does not answer."))
    )
    await expect(next.take()).rejects.toThrow("does not answer")
    expect(next.store.mayOpen(owner)).toBe(false)
    expect((await stored()).lease.holder).toBe("a")
  })

  it("asks nobody after a lease that was given up, or a bot without a journal", async () => {
    const recover = (): Promise<string> =>
      Promise.reject(new Error("Nobody should ask."))
    const bot = start("a")
    await bot.take()
    await bot.order(1)
    await bot.save(0)
    const next = await elsewhere(recover)
    expect(await next.take()).toBe(true)
    // An older version of the bot takes over. It keeps what it does not know.
    const old = { ...(await stored()), orders: ["order-1", "old"] }
    old.lease = { ...old.lease, holder: "old", leaseUntil: now - 1 }
    await remote.store.write(STATE, JSON.stringify(old))
    const last = await elsewhere(recover)
    expect(await last.take()).toBe(true)
    expect(last.orders).toEqual(["order-1", "old"])
  })

  it("does not trust a file that is damaged or older than the copy", async () => {
    const bot = start("a")
    await bot.take()
    const file = "bot/owner/books.a.json"
    const files = journalFiles(folder)
    const early = (await files.read(file)) ?? ""
    await bot.order(1)
    await settle()
    now += LEASE_MS + 1
    for (const [holder, content] of [
      ["b", early],
      ["c", early.slice(0, 50)],
    ] as const) {
      await files.write(file, content)
      let asked = 0
      const next = start(holder, {
        recover: (books) => {
          asked += 1
          return Promise.resolve(books)
        },
      })
      const found = await next.store.read(STATE)
      expect(text(found?.body ?? bytes(""))).toContain("order-1")
      expect(asked).toBe(1)
    }
  })
})

describe("the signal log in the shared store", () => {
  it("that holds another line ends with the trader's own way out", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    // Somebody wrote a line by hand.
    const foreign = chainSignal(NO_SIGNALS, line(99))
    await appendSignals(remote.store, owner, [foreign])
    await bot.order(1)
    await settle()
    bot.decide(2)
    await bot.save()
    await expect(bot.log()).rejects.toThrow(SignalConflict)
    // The trader puts the old files aside and begins a new log.
    bot.signalBreak = { ts: now, why: "Another line." }
    await bot.save()
    const old = await bot.store.list("bot/owner/signals/")
    const names = old.documents.map(({ name }) => name)
    const [name = ""] = names
    expect(text((await bot.store.read(name))?.body ?? bytes(""))).toContain(
      foreign.hash
    )
    await bot.store.remove(names)
    bot.signalBreak = null
    bot.head = NO_SIGNALS
    bot.outbox = []
    await bot.order(3)
    await settle()
    expect(await checkSignalLog(remote.store, owner, bot.head)).toMatchObject({
      ok: true,
      count: 1,
    })
  })

  it("is whole before its files are listed", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    const open = remote.hold()
    await bot.order(1)
    const listing = readSignals(bot.store, owner)
    open()
    expect(await listing).toHaveLength(1)
  })
})

describe("a save that waits for the shared store", () => {
  it.each(["before", "after"] as const)(
    "that fails %s it arrived can be made again with other lines",
    async (trouble) => {
      const bot = start("a")
      await bot.take()
      await settle()
      // A new run, so the save waits.
      bot.run = "r2"
      remote.trouble = trouble
      const { head, outbox, orders } = bot
      bot.decide(1)
      await expect(bot.save()).rejects.toThrow()
      expect(bot.store.mayOpen(owner)).toBe(true)
      // The trader keeps the books it had, and decides something else.
      Object.assign(bot, { head, outbox, orders })
      remote.trouble = "none"
      bot.decide(2)
      expect(await bot.save()).toBe(true)
      await bot.log()
      await settle()
      expect((await stored()).orders).toEqual(["order-2"])
      expect(await checkSignalLog(remote.store, owner, bot.head)).toMatchObject(
        { ok: true, count: 1 }
      )
    }
  )

  it("is not done when giving up the lease failed", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    remote.trouble = "before"
    await expect(bot.save(0)).rejects.toThrow("No answer.")
    await expect(bot.save(0)).rejects.toThrow("No answer.")
    // Past the trouble, straight from the documents.
    const found = await remote.base.read(STATE)
    expect(text(found?.body ?? bytes(""))).toContain(
      `"leaseUntil":${now + LEASE_MS}`
    )
    remote.trouble = "none"
    expect(await bot.save(0)).toBe(true)
    expect((await stored()).lease.leaseUntil).toBe(0)
  })

  it("does not fail because a line of the log could not be copied", async () => {
    const bot = start("a")
    await bot.take()
    await settle()
    const swap = remote.store.compareAndSwap.bind(remote.store)
    remote.store.compareAndSwap = (name, body, expected) =>
      name === STATE
        ? swap(name, body, expected)
        : Promise.reject(new Error("No answer."))
    await bot.order(1)
    await settle()
    bot.run = "r2"
    expect(await bot.save()).toBe(true)
    remote.store.compareAndSwap = swap
    await new Promise((done) => setTimeout(done, 20))
    await settle()
    expect(await readSignals(remote.store, owner)).toHaveLength(1)
  })
})

describe("a disk that cannot be written to", () => {
  it("makes every save wait for the shared store, and says so once it starts and once it ends", async () => {
    const files = failingFiles()
    const heard: (string | null)[] = []
    const bot = start("a", {
      files,
      tellDisk: (_owner, problem) => heard.push(problem),
    })
    files.fails = "full"
    expect(await bot.take()).toBe(true)
    const open = remote.hold()
    bot.decide(1)
    let isSaved = false
    const saving = bot.save().then((is) => (isSaved = is))
    await settle()
    expect(isSaved).toBe(false)
    open()
    expect(await saving).toBe(true)
    await bot.log()
    expect((await stored()).orders).toEqual(["order-1"])
    expect(heard.at(-1)).toBe("No space left on device.")
    files.fails = "no"
    await bot.order(2)
    await settle()
    expect(heard.at(-1)).toBeNull()
    expect((await stored()).orders).toEqual(["order-1", "order-2"])
  })
})

describe("a lease that names a later end, taken from a holder that was given up on", () => {
  /** An order that only the disk of `a` has, under a lease that this clock says still holds. */
  const stuck = async (): Promise<void> => {
    const bot = start("a")
    await bot.take()
    await settle()
    remote.trouble = "before"
    await bot.order(1)
    remote = slowStore(remote.base)
    now += 1_000
  }

  it("counts the newer file on this disk", async () => {
    await stuck()
    const next = start("b", {
      recover: () => Promise.reject(new Error("Nobody should ask.")),
    })
    expect(await next.take(true)).toBe(true)
    expect(next.orders).toEqual(["order-1"])
    expect((await stored()).orders).toEqual(["order-1"])
  })

  it("completes the books without that disk, before it takes the lease", async () => {
    await stuck()
    const asked: LostJournal[] = []
    const other = await mkdtemp(join(folder, "other-"))
    const next = start("b", {
      folder: other,
      recover: (books, lost) => {
        asked.push(lost)
        const state = JSON.parse(books) as { orders: string[] }
        return Promise.resolve(JSON.stringify({ ...state, orders: ["found"] }))
      },
    })
    // The first try completes the books, the second takes the lease with them.
    expect(await next.take(true)).toBe(false)
    expect(await next.take(true)).toBe(true)
    expect((await stored()).orders).toEqual(["found"])
    expect(asked).toMatchObject([{ leaseUntil: now }])
  })
})

describe("a lease measured on a clock that was set back, or on a computer that slept", () => {
  /** A process with a fresh lease, and both clocks in the test's hand. */
  async function confirmed() {
    let steady = 0
    const bot = start("a", { monotonic: () => steady })
    await bot.take()
    await settle()
    const may = (): [boolean, boolean] => [
      bot.store.mayOpen(owner),
      bot.store.mayClose(owner),
    ]
    expect(may()).toEqual([true, true])
    return {
      may,
      pass: (steadyMs: number, wallMs: number) => {
        steady += steadyMs
        now += wallMs
      },
    }
  }

  it.each([
    ["the wall clock went back an hour", LEASE_MS + 1, -3_600_000],
    ["the steady clock stood still in a sleep", 0, LEASE_MS + 1],
  ])("%s: nothing leaves after the lease", async (_name, steadyMs, wallMs) => {
    const { may, pass } = await confirmed()
    pass(steadyMs, wallMs)
    expect(may()).toEqual([false, false])
  })

  it("with less than the room left it closes, and opens nothing", async () => {
    const { may, pass } = await confirmed()
    pass(LEASE_MS - 1_000, LEASE_MS - 1_000)
    expect(may()).toEqual([false, true])
  })
})

describe("the first move from a bot without a journal", () => {
  /** Books as a bot without a journal left them: no mark, and the lease given up. */
  const leftByPlainBot = async (): Promise<void> => {
    const plain = new Process(start("old").store, "old")
    await remote.store.compareAndSwap(STATE, plain.body(0), null)
  }

  /**
   * This test's Blob store, which takes no write after `shut` and can still be
   * read. It stays with this test: a copy that goes on trying reaches no other.
   */
  const shutting = (): { store: DocumentStore; shut: () => void } => {
    const { store } = remote
    let isShut = false
    return {
      store: {
        ...store,
        compareAndSwap: (name, body, expected) =>
          isShut
            ? Promise.reject(new Error("No answer."))
            : store.compareAndSwap(name, body, expected),
      },
      shut: () => void (isShut = true),
    }
  }

  /** The orders that the Blob store has when the save returns. */
  async function copiedBySave(bot: Process, n: number): Promise<string[]> {
    bot.decide(n)
    expect(await bot.save()).toBe(true)
    return (await stored()).orders
  }

  it("waits for the Blob store with every order, also after a restart, and no longer after ten minutes", async () => {
    await leftByPlainBot()
    const first = start("a")
    await first.take()
    expect(await copiedBySave(first, 1)).toContain("order-1")

    now += LEASE_MS + 1
    const door = shutting()
    const second = start("b", { remote: door.store })
    await second.take()
    await settle()
    expect(await copiedBySave(second, 2)).toContain("order-2")

    now += FIRST_MOVE_MS
    await second.save()
    await settle()
    door.shut()
    expect(await copiedBySave(second, 3)).not.toContain("order-3")
  })

  it("does not wait on books that no older bot wrote", async () => {
    const door = shutting()
    const bot = start("a", { remote: door.store })
    await bot.take()
    await settle()
    door.shut()
    expect(await copiedBySave(bot, 1)).not.toContain("order-1")
  })

  /** A disk that answers at once, so a save that is not done after `settle` waits for the Blob store. */
  const quickFiles = (): JournalFiles => {
    const kept = new Map<string, string>()
    return {
      read: (name) => Promise.resolve(kept.get(name) ?? null),
      write: (name, body) => Promise.resolve(void kept.set(name, body)),
      list: () => Promise.resolve([]),
      remove: (name) => Promise.resolve(void kept.delete(name)),
    }
  }

  /** Whether a save with one more order is still not done while the Blob store answers nothing. */
  async function waits(bot: Process, n: number): Promise<boolean> {
    await settle()
    const open = remote.hold()
    let isDone = false
    bot.decide(n)
    const saving = bot.save().then((isSaved) => {
      expect(isSaved).toBe(true)
      isDone = true
    })
    await settle()
    const isWaiting = !isDone
    open()
    await saving
    return isWaiting
  }

  it("ends at the same moment for a process that starts again in the ten minutes", async () => {
    await leftByPlainBot()
    const moved = now
    const files = quickFiles()
    const first = start("a", { files })
    await first.take()
    expect(await waits(first, 1)).toBe(true)
    // It dies. The next one finds books with a journal.
    now = moved + FIRST_MOVE_MS - 10_000
    const second = start("b", { files })
    await second.take()
    expect(await waits(second, 2)).toBe(true)
    now = moved + FIRST_MOVE_MS
    expect(await waits(second, 3)).toBe(false)
  })

  it("comes again after the older bot was put back and wrote, which keeps the mark that it does not know", async () => {
    await leftByPlainBot()
    const files = quickFiles()
    const first = start("a", { files })
    await first.take()
    now += FIRST_MOVE_MS
    await first.save()
    expect(await waits(first, 1)).toBe(false)
    await settle()
    const left = await stored()
    left.lease = { ...left.lease, holder: "old", leaseUntil: 0 }
    await remote.store.write(STATE, JSON.stringify(left))
    const second = start("b", { files })
    await second.take()
    expect(await waits(second, 2)).toBe(true)
  })
})

/** The steps of docs/restore.md, "The books of a bot", with a bucket that keeps old versions. */
describe("books that are brought back from older versions", () => {
  const BUCKET = "documents-test"
  let s3: FakeS3
  beforeEach(() => {
    s3 = fakeS3(BUCKET, { now: () => now })
    remote = slowStore(s3Documents(BUCKET, "us-east-2", s3.settings))
  })
  const bringBack = async (at: number, ...names: string[]): Promise<void> => {
    now += 10_000
    const plan = await planRestore(s3.client, BUCKET, names, at, now)
    await carryOut(s3.client, BUCKET, plan)
  }
  /** Two orders, the moment to go back to, two more, and a clean stop. */
  const wentWrong = async (): Promise<number> => {
    const bot = start("a")
    await bot.take()
    await bot.order(1)
    await bot.order(2)
    await settle()
    const at = (now += 5_000)
    now += 5_000
    await bot.order(3)
    await bot.order(4)
    await settle()
    expect(await bot.save(0)).toBe(true)
    return at
  }
  const LOG = "bot/owner/signals/"

  it("go on with their log from the same moment, once the disk's copy is aside", async () => {
    await bringBack(await wentWrong(), STATE, LOG)
    now += LEASE_MS
    const next = start("b", { folder: join(folder, "a new folder") })
    expect(await next.take()).toBe(true)
    expect(next.orders).toEqual(["order-1", "order-2"])
    await next.order(5)
    await settle()
    expect(await checkSignalLog(remote.store, owner, next.head)).toMatchObject({
      ok: true,
      count: 3,
    })
  })

  it("lose to the disk's copy while that is there, and their log does not fit it", async () => {
    await bringBack(await wentWrong(), STATE, LOG)
    now += LEASE_MS
    const next = start("b")
    expect(await next.take()).toBe(true)
    expect(next.orders).toHaveLength(4)
    next.decide(5)
    await next.save()
    await expect(next.log()).rejects.toThrow(SignalConflict)
  })

  it("go on without a loss when only the copy in the bucket was damaged and the bot is down", async () => {
    const bot = start("a")
    await bot.take()
    await bot.order(1)
    await settle()
    // It dies before its last order is copied.
    remote.trouble = "before"
    await bot.order(2)
    const at = (now += 5_000)
    now += 5_000
    remote = slowStore(remote.base)
    await remote.base.write(STATE, "{}")
    await bringBack(at, STATE)
    now += LEASE_MS
    const next = start("b")
    expect(await next.take()).toBe(true)
    expect(next.orders).toEqual(["order-1", "order-2"])
    await next.log()
    await next.order(3)
    await settle()
    expect(await checkSignalLog(remote.store, owner, next.head)).toMatchObject({
      ok: true,
      count: 3,
    })
  })
})
