/** The bots of the list in one process: which thread runs which, and what becomes of the others when one begins, ends or fails. */
import { EventEmitter } from "node:events"

import type { BotControl } from "@ktrader/core"
import type { ListedBot } from "@ktrader/core/bots/list"
import { addBot, putAway } from "@ktrader/core/bots/list"
import type { DocumentStore } from "@ktrader/db"
import {
  botFolder,
  changeBotControl,
  changeBotList,
  ownerOfBot,
  readBotState,
  readBotStatus,
} from "@ktrader/db"
import type { SelfLearningOrder } from "@ktrader/live/jobs/self-learning"
import { describe, expect, it } from "vitest"

import type { CrewNews } from "./crew"
import { EXIT, runBot } from "./start"
import type { BotClients } from "./start"
import { LIMITS, OWNER, ruleWith } from "./testing/bench"
import {
  BITCOIN,
  ETHER,
  LOOK_MS,
  onEther,
  processWith,
  sharedStore,
  WAITS,
} from "./testing/bot-process"
import { leaveLearning } from "./testing/learning"
import { AGAIN_MS, placeOf, runThreads } from "./threads"
import type { ThreadTask, Wire } from "./threads"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

const bot = (
  id: string,
  side: ListedBot["side"],
  more: Partial<ListedBot> = {}
): Omit<ListedBot, "archivedTs"> => ({
  id,
  name: `Bot ${id}`,
  side,
  series: side === "real" ? "KXETH15M" : null,
  share: side === "real" ? 4_000 : null,
  version: null,
  createdTs: 1,
  ...more,
})

const ownerOf = (id: string, side: ListedBot["side"]) =>
  ownerOfBot(OWNER, { id, side })

/** A process whose threads all run in this one, with a way to make one of them die. */
function threaded(
  store: DocumentStore = sharedStore(),
  more: Pick<BotClients, "startSelfLearning"> = {}
) {
  const listeners = new Map<object, (news: CrewNews) => void>()
  const wire = (): Wire => {
    const me = {}
    return {
      post(news) {
        for (const [other, listener] of listeners)
          if (other !== me) listener(structuredClone(news))
      },
      onNews: (listener) => void listeners.set(me, listener),
    }
  }
  const tasks: ThreadTask[] = []
  const codes = new Map<string, number>()
  const deaths = new Map<string, (code: number) => void>()
  const process = processWith({}, more, {
    store,
    runProcess: (env, clients) =>
      runThreads(env, clients, wire(), (task) => {
        tasks.push(task)
        const own: BotClients = {
          ...clients,
          // Only the first thread of a process hears its signals.
          signals: new EventEmitter(),
          // A thread that died writes nothing any more.
          openDocuments: () => {
            const stopped = (): never => {
              throw new Error("This thread is gone.")
            }
            const isGone = (): boolean => !deaths.has(key)
            return {
              ...store,
              write: (...about) =>
                isGone() ? stopped() : store.write(...about),
              compareAndSwap: (...about) =>
                isGone() ? stopped() : store.compareAndSwap(...about),
            }
          },
        }
        const key = `${task.thread}/${task.attempt}`
        const died = new Promise<number>((resolve) => deaths.set(key, resolve))
        return Promise.race([
          died,
          runBot(env, own, placeOf(task, wire())),
        ]).then((code) => {
          deaths.delete(key)
          codes.set(key, code)
          return code
        })
      }),
  })
  return {
    process,
    run: (ms: number) => process.run(ms),
    tasks,
    codes,
    die(key: string): void {
      deaths.get(key)?.(1)
    },
    status: (id: string, side: ListedBot["side"]) =>
      readBotStatus(store, ownerOf(id, side)),
    books: async (id: string, side: ListedBot["side"]) =>
      (await readBotState(store, ownerOf(id, side))).saved,
    list: (change: Parameters<typeof changeBotList>[2]) =>
      changeBotList(store, OWNER, change),
    /** On paper, whatever the bot: a thread of its own is what the bots with real money have here. */
    start: (
      id: string,
      rule = WAITS,
      {
        side = "paper",
        plan = { kind: "rule", rule, counted: false, checksum: null },
      }: Partial<Pick<ListedBot, "side"> & Pick<BotControl, "plan">> = {}
    ) =>
      changeBotControl(store, ownerOf(id, side), process.now(), () => ({
        enabled: true,
        mode: "paper",
        plan,
        limits: LIMITS,
        armedTs: process.now(),
        armedUntil: null,
        flattenOnStop: false,
      })),
  }
}

describe("the threads of the process", () => {
  it("gives each bot with real money its own, and the first paper bots the first", async () => {
    const store = sharedStore()
    await changeBotList(store, OWNER, (bots) =>
      addBot(addBot(bots, bot("b00001", "real")), bot("b00002", "paper"))
    )
    const all = threaded(store)
    await all.run(3_000)
    expect(all.tasks.map(({ thread, attempt }) => [thread, attempt])).toEqual([
      ["real", 1],
      ["b00001", 1],
    ])
    for (const [id, side] of [
      ["real", "real"],
      ["paper", "paper"],
      ["b00001", "real"],
      ["b00002", "paper"],
    ] as const)
      expect(await all.status(id, side), id).toMatchObject({ listed: true })
    // One process, so one name in every lease.
    const holders = new Set([
      (await all.books("real", "real"))?.lease.holder,
      (await all.books("b00001", "real"))?.lease.holder,
      (await all.books("b00002", "paper"))?.lease.holder,
    ])
    expect(holders.size).toBe(1)
  })

  it("starts a bot that is added and ends one that is put away, and leaves the others alone", async () => {
    const all = threaded()
    await all.process.arm()
    await all.run(3_000)
    const before = (await all.books("paper", "paper"))?.run?.id
    await all.list((bots) =>
      addBot(addBot(bots, bot("b00001", "real")), bot("b00002", "paper"))
    )
    await all.run(8_000)
    expect(all.tasks.map(({ thread }) => thread)).toEqual(["real", "b00001"])
    expect(await all.status("b00002", "paper")).not.toBeNull()
    await all.list((bots) =>
      putAway(
        putAway(bots, "b00001", all.process.now()),
        "b00002",
        all.process.now()
      )
    )
    await all.run(8_000)
    expect(all.codes).toEqual(new Map([["b00001/1", EXIT.done]]))
    for (const [id, side] of [
      ["b00001", "real"],
      ["b00002", "paper"],
    ] as const)
      expect((await all.books(id, side))?.lease.leaseUntil).toBeLessThanOrEqual(
        all.process.now()
      )
    expect(all.process.code).toBeNull()
    expect(await all.books("paper", "paper")).toMatchObject({
      run: { id: before, endedTs: null },
    })
  })

  it("keeps a bot that was added while a slow read of the list was under way", async () => {
    const made = sharedStore()
    let isSlow = false
    const isWaiting = (): boolean => isSlow
    const store: DocumentStore = {
      ...made,
      async read(name) {
        const answer = await made.read(name)
        if (!isSlow || !name.endsWith("/bots.json")) return answer
        isSlow = false
        await new Promise<void>((done) => all.process.after(7_000, done))
        return answer
      },
    }
    const all = threaded(store)
    await all.run(3_000)
    isSlow = true
    while (isWaiting()) await all.run(LOOK_MS)
    await all.list((bots) => addBot(bots, bot("b00002", "paper")))
    const from = all.process.lines.length
    await all.run(20_000)
    const events = all.process.lines
      .slice(from)
      .filter(({ message }) => message.startsWith("Bot b00002: "))
      .map(({ event }) => event)
    expect(events).toContain("lease_taken")
    expect(events.filter((event) => event === "lease_taken")).toHaveLength(1)
    expect(events).not.toContain("shift_ending")
  })

  it("says which bot a slow look was about", async () => {
    const made = sharedStore()
    let isSlow = false
    const store: DocumentStore = {
      ...made,
      async compareAndSwap(name, ...about) {
        const isBooks =
          name === `${botFolder(ownerOf("b00002", "paper"))}state.json`
        if (isSlow && isBooks) {
          isSlow = false
          await new Promise<void>((done) => all.process.after(6_000, done))
        }
        return made.compareAndSwap(name, ...about)
      },
    }
    await changeBotList(store, OWNER, (bots) =>
      addBot(bots, bot("b00002", "paper"))
    )
    const all = threaded(store)
    await all.run(3_000)
    isSlow = true
    await all.run(60_000)
    const slow = all.process.lines.filter(({ event }) => event === "look_slow")
    expect(slow.map(({ message }) => message)).toEqual([
      "Bot b00002: One look took 6 seconds.",
    ])
  })

  it("starts a thread that died again, which goes on at once, and no other notices", async () => {
    const all = threaded()
    await all.list((bots) => addBot(bots, bot("b00001", "real")))
    await all.run(6_000)
    const [first, other] = [
      (await all.books("b00001", "real"))?.lease.holder,
      (await all.books("real", "real"))?.lease.holder,
    ]
    all.die("b00001/1")
    // Far sooner than the lease of the one that died runs out.
    await all.run(AGAIN_MS + 3_000)
    expect(all.tasks.map(({ thread, attempt }) => [thread, attempt])).toEqual([
      ["real", 1],
      ["b00001", 1],
      ["b00001", 2],
    ])
    expect(all.process.events()).toContain("thread_ended")
    expect((await all.books("b00001", "real"))?.lease.holder).toBe(`${first}-2`)
    expect((await all.books("real", "real"))?.lease.holder).toBe(other)
  })

  const tenMore = async (store: DocumentStore): Promise<void> => {
    const ids = Array.from({ length: 10 }, (_, i) => `b0000${i}`)
    await changeBotList(store, OWNER, (bots) =>
      ids.reduce((all, id) => addBot(all, bot(id, "paper")), bots)
    )
  }

  it("starts a thread of paper bots that died again, and the first one goes on", async () => {
    const store = sharedStore()
    await tenMore(store)
    const all = threaded(store)
    await all.run(6_000)
    const holder = async (id: string) =>
      (await all.books(id, "paper"))?.lease.holder
    const first = await holder("b00000")
    expect(await holder("b00009")).toBe(first)
    all.die("paper-2/1")
    await all.run(AGAIN_MS + 3_000)
    expect(await holder("b00009")).toBe(`${first}-2`)
    expect(await holder("b00000")).toBe(first)
  })

  it("learns what a paper bot of another thread trades by", async () => {
    const orders: SelfLearningOrder[] = []
    const store = sharedStore()
    await tenMore(store)
    const all = threaded(store, {
      startSelfLearning: (order) => {
        orders.push(order)
        return {
          ended: new Promise(() => undefined),
          end: () => undefined,
          kill: () => undefined,
        }
      },
    })
    await leaveLearning(store, all.process.now() - DAY, undefined, ETHER)
    // It runs in the second thread, and no other bot trades anything.
    await all.start("b00009", WAITS, { plan: onEther(WAITS) })
    for (let minutes = 0; orders.length === 0 && minutes < 30; minutes++)
      await all.run(MINUTE)
    expect(orders).toMatchObject([{ usual: [ETHER], nightly: [], nights: [] }])
  })

  it("starts one process that learns in place of the web app, for the bots of all threads", async () => {
    const orders: SelfLearningOrder[] = []
    const told: string[] = []
    const store = sharedStore()
    const all = threaded(store, {
      startSelfLearning: (order) => {
        orders.push(order)
        return {
          ended: new Promise(() => undefined),
          end: () => void told.push("end"),
          kill: () => void told.push("kill"),
        }
      },
    })
    await all.list((bots) => addBot(bots, bot("b00001", "real")))
    const old = all.process.now() - DAY
    await leaveLearning(store, old, undefined, BITCOIN)
    await leaveLearning(store, old, undefined, ETHER)
    await all.start("paper")
    await all.start("b00001", WAITS, { side: "real", plan: onEther(WAITS) })
    // The first look at what was learned may come before a bot has said what it trades.
    for (let minutes = 0; orders.length === 0 && minutes < 30; minutes++)
      await all.run(MINUTE)
    // Neither the thread of the old bot with real money nor that of the new one starts a second one.
    await all.run(5 * MINUTE)
    expect(orders).toMatchObject([
      { usual: [BITCOIN, ETHER], nightly: [], nights: [] },
    ])
    all.process.signals.emit("SIGTERM")
    expect(told).toEqual(["end"])
  })

  it("hands every bot over when the process is told to stop", async () => {
    const all = threaded()
    await all.list((bots) =>
      addBot(addBot(bots, bot("b00001", "real")), bot("b00002", "paper"))
    )
    await all.run(3_000)
    all.process.signals.emit("SIGTERM")
    await all.run(5_000)
    expect(all.process.code).toBe(EXIT.done)
    expect([...all.codes.values()]).toEqual([EXIT.done, EXIT.done])
    for (const [id, side] of [
      ["real", "real"],
      ["paper", "paper"],
      ["b00001", "real"],
      ["b00002", "paper"],
    ] as const)
      expect(
        (await all.books(id, side))?.lease.leaseUntil,
        id
      ).toBeLessThanOrEqual(all.process.now())
  })
})

describe("eleven paper bots in two threads", () => {
  const ids = Array.from({ length: 10 }, (_, i) => `b0000${i}`)

  it("trade side by side, and what happens to one happens to no other", async () => {
    const reads = new Map<string, number>()
    const made = sharedStore()
    const store: DocumentStore = {
      ...made,
      read(name) {
        reads.set(name, (reads.get(name) ?? 0) + 1)
        // The books of one bot are damaged from the start.
        if (name === `${botFolder(ownerOf("b00003", "paper"))}state.json`)
          return Promise.resolve({
            body: new TextEncoder().encode("{"),
            etag: "x",
          })
        return made.read(name)
      },
    }
    await changeBotList(store, OWNER, (bots) =>
      ids.reduce((all, id) => addBot(all, bot(id, "paper")), bots)
    )
    const all = threaded(store)
    for (const [i, id] of ids.entries())
      await all.start(
        id,
        ruleWith({
          order: {
            kind: "wait",
            offset: 0,
            cancelAfter: 600,
            cancelOnMove: null,
          },
          size: { kind: "contracts", contracts: i + 1 },
        })
      )
    await all.run(10_000)
    const healthy = ids.filter((id) => id !== "b00003")
    // With the paper bot that is always there they are eleven, so the last one has a second thread.
    expect(all.tasks.map(({ thread }) => thread)).toEqual(["real", "paper-2"])
    // Each names its thread, so that the heartbeat can tell which ones hear Kalshi late.
    for (const [id, side, thread] of [
      ["real", "real", "real"],
      ["paper", "paper", "paper-1"],
      ["b00000", "paper", "paper-1"],
      ["b00009", "paper", "paper-2"],
    ] as const)
      expect(
        (await readBotStatus(store, ownerOf(id, side)))?.lateMessages?.thread,
        id
      ).toBe(thread)
    for (const id of healthy) {
      const books = await all.books(id, "paper")
      expect(books?.run?.id.slice(-6), id).toBe(id)
      expect(Object.values(books?.ledger ?? {}), id).toMatchObject([
        {
          order: { status: "resting", qty: (Number(id.slice(-1)) + 1) * 100 },
        },
      ])
    }
    // One is stopped. The other eight go on.
    await changeBotControl(
      store,
      ownerOf("b00000", "paper"),
      all.process.now(),
      () => ({
        enabled: false,
      })
    )
    await all.run(10_000)
    expect((await all.books("b00000", "paper"))?.run?.endedTs).not.toBeNull()
    for (const id of healthy.slice(1))
      expect((await all.books(id, "paper"))?.run?.endedTs, id).toBeNull()

    // Ten bots read their commands far less often than ten times one bot.
    const readsOf = (owner: ReturnType<typeof ownerOf>): number =>
      reads.get(`${botFolder(owner)}control.json`) ?? 0
    reads.clear()
    await all.run(120_000)
    const ten = healthy.reduce(
      (sum, id) => sum + readsOf(ownerOf(id, "paper")),
      0
    )
    expect(ten).toBeLessThan(3 * readsOf(ownerOf("paper", "paper")))
    expect(ten).toBeGreaterThan(0)
  })
})
