/** Deleting a run, from the button and from an agent's request. */
import {
  DEFAULT_LIMITS,
  defaultPlan,
  type SignalEntry,
  type SignalLine,
} from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import {
  appendSignals,
  type BotRun,
  chainSignal,
  getRun,
  NO_SIGNALS,
  saveBotHistory,
  type Viewer,
  writeBotStatus,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { startResultSign } from "@ktrader/core/watch/result-sign"
import {
  NO_RESULT_SIGNS,
  resultSignDocuments,
  streamKey,
} from "@ktrader/live/result-signs"
import type { SavedResultStream } from "@ktrader/live/result-signs"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import type { Asker } from "../../../server/capabilities/invoke"
import { botStatus, NOW, OWNER, testTools } from "../../../server/testing/tools"
import { invokeWithWhy as invoke } from "../../../server/testing/invoke"
import {
  type BotTools,
  deleteRun,
  readAccounts,
  readBot,
  readHistory,
} from "./service"

const HOUR = 3_600_000
const ask = { check: false, run: null, before: null } as const

const stop = (runId: string): SignalLine => ({
  kind: "stop",
  ts: NOW,
  runId,
  reason: "shutdown",
  note: "",
})
/** The first two are of the run that is deleted. */
const LINES = [stop("gone"), stop("gone"), stop("other"), stop("other")]

describe("deleting a run", () => {
  let database: TestDatabase
  beforeAll(async () => {
    database = await openTestDatabase()
    await ensureSchema(database.db)
  })
  afterAll(() => database.close())
  beforeEach(() => startOver(database))

  const bench = (): BotTools => ({
    sample: null,
    viewer: OWNER,
    caller: "person",
    store: testTools().store,
    openDb: () => Promise.resolve(database.db),
    commit: "a".repeat(40),
    now: () => NOW,
    newId: () => "id",
  })
  const runOf = (id: string, changes: Partial<BotRun> = {}): BotRun => ({
    id,
    mode: "paper",
    plan: defaultPlan(),
    limits: DEFAULT_LIMITS,
    limitChanges: [],
    startedTs: NOW - HOUR,
    updatedTs: NOW,
    endedTs: NOW,
    stopReason: null,
    pnl: 0,
    fees: 0,
    ...changes,
  })
  const agent = (): Asker => ({
    viewer: OWNER,
    tools: testTools(OWNER, () => Promise.resolve(database.db)),
    via: "mcp",
    conversation: null,
  })
  const save = (id: string, changes: Partial<BotRun> = {}) =>
    saveBotHistory(database.db, OWNER, {
      run: runOf(id, changes),
      equity: [{ ts: NOW, pnl: 0 }],
    })
  const historyOf = async (tools: BotTools, check: false | "all" = false) => {
    const answer = await readHistory(tools, { ...ask, check })
    if (!answer.ok) throw new Error(answer.refusal.error)
    return answer.value
  }
  const runsOf = async (tools: BotTools) => {
    const { orders } = await historyOf(tools)
    if (orders.state !== "ready") throw new Error("No runs were read.")
    return orders.runs.map(({ id }) => id).sort()
  }

  it("takes the run out of the signs of the watch, which have counted it", async () => {
    const tools = bench()
    await save("gone")
    const stream: SavedResultStream = {
      side: "paper",
      series: "KXETH15M",
      hash: "a".repeat(64),
      version: null,
      has: true,
      seenTs: NOW,
      state: { ...startResultSign(), lastTs: NOW, counted: 4 },
      rounds: [{ ts: NOW, share: 0.5, counted: true, measure: null }],
      rang: [],
      doubted: [],
      runs: ["gone"],
    }
    await resultSignDocuments.results.save(tools.store, {
      ...NO_RESULT_SIGNS,
      streams: { [streamKey(stream)]: stream },
    })
    expect(await deleteRun(tools, { runId: "gone" })).toMatchObject({
      ok: true,
    })
    const { value } = await resultSignDocuments.results.load(tools.store)
    expect(value?.streams[streamKey(stream)]).toMatchObject({
      state: { counted: 0, lastTs: NOW },
      rounds: [],
      runs: [],
    })
  })

  it("takes the run and its lines in the log, and leaves the others", async () => {
    const tools = bench()
    const entries: SignalEntry[] = []
    for (const line of LINES) {
      const { seq, hash } = entries.at(-1) ?? NO_SIGNALS
      entries.push(chainSignal({ seq, hash }, line))
    }
    await appendSignals(tools.store, OWNER, entries)
    await save("gone")
    await save("other")
    expect(await deleteRun(tools, { runId: "gone" })).toEqual({
      ok: true,
      value: { runId: "gone" },
    })
    expect(await runsOf(tools)).toEqual(["other"])
    const { log, check } = await historyOf(tools, "all")
    if (log.state !== "ready") throw new Error("The log was not read.")
    expect(log.entries.map(({ seq }) => seq)).toEqual([4, 3])
    // The chain is as whole as before.
    expect(check).toMatchObject({ ok: true, count: LINES.length })
  })

  it("pages past the lines of a deleted run to the older ones of another", async () => {
    const tools = bench()
    const entries: SignalEntry[] = []
    for (let n = 1; n <= 7; n++) {
      const { seq, hash } = entries.at(-1) ?? NO_SIGNALS
      const line = stop(n >= 3 && n <= 6 ? "gone" : "other")
      entries.push(chainSignal({ seq, hash }, line))
    }
    await appendSignals(tools.store, OWNER, entries)
    await writeBotStatus(tools.store, OWNER, {
      ...botStatus("paper"),
      signals: { seq: 7, hash: entries.at(-1)?.hash ?? "" },
    })
    await save("gone")
    await deleteRun(tools, { runId: "gone" })
    const pages: number[][] = []
    let beforeLine: number | null = null
    do {
      const answer = await readHistory(tools, { ...ask, beforeLine, most: 2 })
      if (!answer.ok || answer.value.log.state !== "ready")
        throw new Error("The log was not read.")
      pages.push(answer.value.log.entries.map(({ seq }) => seq))
      beforeLine = answer.value.log.older ?? null
    } while (beforeLine !== null)
    expect(pages).toEqual([[7], [], [2], [1]])
  })

  it("pages through every order of a run for an agent, each once", async () => {
    await saveBotHistory(database.db, OWNER, {
      orders: Array.from({ length: 130 }, (_, n) => ({
        clientId: `many-${String(n).padStart(4, "0")}`,
        orderId: `paper-${n}`,
        ticker: "TEST",
        book: "bid" as const,
        price: 5_400,
        qty: 100,
        tif: "ioc" as const,
        postOnly: false,
        reduceOnly: false,
        expiresTs: NOW,
        reason: "",
        status: "canceled" as const,
        filledQty: 0,
        avgPrice: 0,
        fees: 0,
        // Three at the same moment.
        createdTs: NOW - HOUR + Math.floor(n / 3),
        updatedTs: NOW,
        error: null,
      })),
      run: runOf("many"),
    })
    const seen: string[] = []
    let before: string | null = null
    do {
      const answer = await invoke(
        "bot_history",
        { bot: "paper", run: "many", before },
        agent()
      )
      if (!answer.ok || answer.value.kind !== "done")
        throw new Error("The history was not read.")
      const { orders } = answer.value.value as {
        orders: { orders: { clientId: string }[]; older: string | null }
      }
      expect(orders.orders.length).toBeLessThanOrEqual(40)
      seen.push(...orders.orders.map(({ clientId }) => clientId))
      before = orders.older
    } while (before !== null)
    expect(seen).toHaveLength(130)
    expect(new Set(seen).size).toBe(130)
  })

  it("pages through every line of the log for an agent, each once", async () => {
    const asker = agent()
    const entries: SignalEntry[] = []
    for (let n = 1; n <= 90; n++) {
      const { seq, hash } = entries.at(-1) ?? NO_SIGNALS
      entries.push(chainSignal({ seq, hash }, stop("other")))
    }
    await appendSignals(asker.tools.store, OWNER, entries)
    const seen: number[] = []
    let beforeLine: number | null = null
    do {
      const answer = await invoke(
        "bot_history",
        { bot: "paper", beforeLine },
        asker
      )
      if (!answer.ok || answer.value.kind !== "done")
        throw new Error("The history was not read.")
      const { signals, olderLine } = answer.value.value as {
        signals: { line: number }[]
        olderLine: number | null
      }
      expect(signals.length).toBeLessThanOrEqual(40)
      seen.push(...signals.map(({ line }) => line))
      beforeLine = olderLine
    } while (beforeLine !== null)
    expect(seen).toEqual(entries.map(({ seq }) => seq).reverse())
  })

  it("takes what the bot had counted of its paper account, and leaves other accounts", async () => {
    const tools = bench()
    const totals = {
      orders: 1,
      qty: 100,
      days: 1,
      pnl: 0,
      perContract: 0,
      margin: null,
    }
    const account = (openedTs: number, endedTs: number) => ({
      openedTs,
      endedTs,
      totals,
      fall: 0,
      verdicts: [],
    })
    const first = account(NOW - 4 * HOUR, NOW - 2 * HOUR)
    // Asked for while the first one still held something.
    const second = account(NOW - 3 * HOUR, NOW)
    await writeBotStatus(tools.store, OWNER, {
      ...botStatus("paper"),
      endedPaperRuns: [first, second],
    })
    await save("gone", { startedTs: NOW - 2.5 * HOUR, endedTs: NOW - 2 * HOUR })
    await save("other", { startedTs: NOW - HOUR })
    const shown = async () => {
      const answer = await readBot(tools)
      return answer.ok ? answer.value.status?.endedPaperRuns : null
    }
    expect(await shown()).toEqual([first, second])
    // Another bot on paper traded at the same time. Its run was never a part of these.
    const startedTs = NOW - 2.5 * HOUR
    const others = newRunId(false, startedTs, "b00001")
    await save(others, { startedTs, endedTs: NOW - 2 * HOUR })
    expect((await deleteRun(tools, { runId: others })).ok).toBe(true)
    expect(await shown()).toEqual([first, second])
    // The bot with real money traded then as well. Its run was of no paper account.
    const real = newRunId(true, startedTs)
    await save(real, { mode: "live", startedTs, endedTs: NOW - 2 * HOUR })
    expect((await deleteRun(tools, { runId: real })).ok).toBe(true)
    expect(await shown()).toEqual([first, second])
    await deleteRun(tools, { runId: "gone" })
    expect(await shown()).toEqual([second])
    // The bar on every page asks all the time, and leaves the database asleep.
    const openDb = vi.fn(tools.openDb)
    const asked = { ...tools, openDb }
    expect((await readAccounts(asked, asked)).ok).toBe(true)
    expect(openDb).not.toHaveBeenCalled()
  })

  it("refuses the run that is going on, and takes one that was cut off", async () => {
    const tools = bench()
    await save("open", { endedTs: null })
    await save("cut", { endedTs: null })
    await writeBotStatus(tools.store, OWNER, {
      ...botStatus("paper"),
      runId: "open",
    })
    expect(await deleteRun(tools, { runId: "open" })).toMatchObject({
      ok: false,
      refusal: { reason: "run_open" },
    })
    expect((await deleteRun(tools, { runId: "cut" })).ok).toBe(true)
    expect(await runsOf(tools)).toEqual(["open"])
  })

  it.each(["live", "demo"] as const)(
    "takes a run in the mode %s once it has ended, and refuses it before",
    async (mode) => {
      const tools = bench()
      await save("open", { mode, endedTs: null })
      expect(await deleteRun(tools, { runId: "open" })).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "run_open" },
      })
      expect(await getRun(database.db, OWNER, "open")).not.toBeNull()
      await save("ended", { mode })
      expect((await deleteRun(tools, { runId: "ended" })).ok).toBe(true)
      expect(await getRun(database.db, OWNER, "ended")).toBeNull()
      expect(await getRun(database.db, OWNER, "open")).not.toBeNull()
    }
  )

  it("is refused without permission, a run, or a database", async () => {
    await save("kept")
    const reasonOf = async (tools: BotTools, runId: unknown = "kept") => {
      const answer = await deleteRun(tools, { runId })
      return answer.ok ? null : answer.refusal.reason
    }
    const member: Viewer = {
      userId: "someone",
      role: "member",
      accountId: "someones",
    }
    expect(await reasonOf({ ...bench(), viewer: member })).toBe("not_allowed")
    expect(await reasonOf(bench(), 7)).toBe("bad_request")
    expect(await reasonOf(bench(), "none")).toBe("no_such_run")
    const none = () => Promise.resolve(null)
    expect(await reasonOf({ ...bench(), openDb: none })).toBe("no_database")
    const down = () => Promise.reject(new Error("no answer"))
    expect(await reasonOf({ ...bench(), openDb: down })).toBe("unreachable")
    expect(await getRun(database.db, OWNER, "kept")).not.toBeNull()
  })

  it("happens at once for an agent", async () => {
    await save("gone")
    expect(
      await invoke("bot_run_delete", { runId: "gone" }, agent())
    ).toMatchObject({ ok: true, value: { kind: "done" } })
    expect(await getRun(database.db, OWNER, "gone")).toBeNull()
  })
})
