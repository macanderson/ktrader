/** Deleting a run on paper, from the button and from an agent's request. */
import {
  DEFAULT_LIMITS,
  defaultPlan,
  type SignalEntry,
  type SignalLine,
} from "@ktrader/core"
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
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { approve } from "../../../server/capabilities/approve"
import { type Asker, invoke } from "../../../server/capabilities/invoke"
import { botStatus, NOW, OWNER, testTools } from "../../../server/testing/tools"
import { type BotTools, deleteRun, readBot, readHistory } from "./service"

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

describe("deleting a run on paper", () => {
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
    store: testTools().store,
    openDb: () => Promise.resolve(database.db),
    commit: "a".repeat(40),
    now: () => NOW,
    newId: () => "id",
  })
  const save = (id: string, changes: Partial<BotRun> = {}) =>
    saveBotHistory(database.db, OWNER, {
      run: {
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
      },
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
    await deleteRun(tools, { runId: "gone" })
    expect(await shown()).toEqual([second])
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
    "refuses a run in the mode %s",
    async (mode) => {
      const tools = bench()
      await save("kept", { mode })
      expect(await deleteRun(tools, { runId: "kept" })).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "not_paper" },
      })
      expect(await getRun(database.db, OWNER, "kept")).not.toBeNull()
    }
  )

  it("is refused without permission, a run, or a database", async () => {
    await save("kept")
    const reasonOf = async (tools: BotTools, runId: unknown = "kept") => {
      const answer = await deleteRun(tools, { runId })
      return answer.ok ? null : answer.refusal.reason
    }
    const member: Viewer = { userId: "someone", role: "member" }
    expect(await reasonOf({ ...bench(), viewer: member })).toBe("not_allowed")
    expect(await reasonOf(bench(), 7)).toBe("bad_request")
    expect(await reasonOf(bench(), "none")).toBe("no_such_run")
    const none = () => Promise.resolve(null)
    expect(await reasonOf({ ...bench(), openDb: none })).toBe("no_database")
    const down = () => Promise.reject(new Error("no answer"))
    expect(await reasonOf({ ...bench(), openDb: down })).toBe("unreachable")
    expect(await getRun(database.db, OWNER, "kept")).not.toBeNull()
  })

  it("is only asked for by an agent, and happens with the owner's yes", async () => {
    const tools = testTools()
    const openDb = () => Promise.resolve(database.db)
    const asker: Asker = {
      viewer: OWNER,
      tools: {
        ...tools,
        openDb,
        bot: async (side) => ({ ...(await tools.bot(side)), openDb }),
      },
      via: "mcp",
      conversation: null,
    }
    await save("gone")
    const asked = await invoke("bot_run_delete", { runId: "gone" }, asker)
    if (!asked.ok || asked.value.kind !== "asked")
      throw new Error("It was not asked for.")
    expect(await getRun(database.db, OWNER, "gone")).not.toBeNull()
    const { id } = asked.value.approval
    expect(await approve(id, "button", asker)).toMatchObject({
      value: { state: "done" },
    })
    expect(await getRun(database.db, OWNER, "gone")).toBeNull()
  })
})
