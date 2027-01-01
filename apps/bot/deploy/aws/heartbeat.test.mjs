import { DEFAULT_LIMITS, SIGNAL_GENESIS } from "@ktrader/core"
import { addBot, putAway } from "@ktrader/core/bots/list"
import {
  appendSignals,
  armBot,
  changeBotList,
  chainSignal,
  getViewer,
  NO_SIGNALS,
  openDocuments,
  readBotStatus,
  writeBotStatus,
} from "@ktrader/db"
import { createBlobService, TEST_TOKEN } from "@ktrader/db/testing/blob-service"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { leaveLearning } from "../../src/testing/learning"
import {
  clockGapOf,
  news,
  signOfLife,
  speedOf,
  watchedBots,
} from "./heartbeat.mjs"

const NOW = Date.UTC(2026, 11, 28, 15)
const SECOND = 1_000

beforeEach(() => {
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", TEST_TOKEN)
  vi.stubGlobal("fetch", createBlobService().fetch)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const theStore = () => openDocuments({ BLOB_READ_WRITE_TOKEN: TEST_TOKEN })

const status = (heartbeatTs, changes = {}) => ({
  runId: null,
  heartbeatTs,
  revision: 0,
  mode: "paper",
  state: "off",
  stopReason: null,
  note: "",
  limits: DEFAULT_LIMITS,
  cash: 0,
  atRisk: 0,
  pnlToday: 0,
  pnlTotal: 0,
  feesTotal: 0,
  drawdown: 0,
  armedUntil: 0,
  rule: null,
  shift: { holder: "a", startedTs: 0, endsTs: null, leaseUntil: 0 },
  signals: { seq: 0, hash: SIGNAL_GENESIS },
  problem: null,
  openOrders: [],
  positions: [],
  ...changes,
})

describe("the sign of life", () => {
  const seen = (seconds) => status(NOW - seconds * SECOND)

  it("is there while both bots write their status", () => {
    expect(signOfLife({ real: seen(5), paper: seen(40) }, NOW)).toEqual({
      isAlive: true,
      says: "The bot with real money showed its last sign of life 5 seconds ago. The paper bot showed its last sign of life 40 seconds ago.",
    })
  })

  it("is gone when either of them is silent, even if the process still runs", () => {
    const { isAlive, says } = signOfLife(
      { real: seen(90), paper: seen(5) },
      NOW
    )
    expect(isAlive).toBe(false)
    expect(says).toContain("real money showed its last sign of life 90 seconds")
    expect(signOfLife({ real: seen(5), paper: seen(90) }, NOW).isAlive).toBe(
      false
    )
  })

  it("does not wait for a bot with real money that a version does not have", () => {
    expect(signOfLife({ real: null, paper: seen(5) }, NOW).isAlive).toBe(true)
  })

  it("is not there when no bot has ever run", () => {
    expect(signOfLife({ real: null, paper: null }, NOW).isAlive).toBe(false)
  })
})

describe("a bot of the list with real money", () => {
  const ETHER = {
    id: "b00001",
    name: "Ether",
    side: "real",
    series: "KXETH15M",
    share: 4_000,
    version: null,
    createdTs: 1,
  }
  const withEther = async (store) => {
    await changeBotList(store, await getViewer(), (bots) =>
      addBot(
        addBot(bots, ETHER),
        // Nobody gets a message about one of the many paper bots.
        { ...ETHER, id: "b00002", name: "Test", side: "paper", share: null }
      )
    )
    return watchedBots(store)
  }

  it("is watched like the two that are always there", async () => {
    const bots = await withEther(theStore())
    expect(bots.map(({ id }) => id)).toEqual(["real", "b00001", "paper"])
    const statuses = {
      real: status(NOW),
      paper: status(NOW),
      b00001: status(NOW - 90 * SECOND),
    }
    expect(signOfLife(statuses, NOW, bots)).toMatchObject({
      isAlive: false,
      says: expect.stringContaining(
        'The bot "Ether" showed its last sign of life 90 seconds ago.'
      ),
    })
    // A version of the bot that does not know the list writes no status for it.
    expect(signOfLife({ ...statuses, b00001: null }, NOW, bots).isAlive).toBe(
      true
    )
  })

  it("has messages under its own name", async () => {
    const store = theStore()
    const bots = await withEther(store)
    const ended = status(NOW, {
      runId: "m1b00001",
      stopReason: "total_loss",
      state: "halted",
      note: "The loss is at its limit.",
    })
    const { messages, memory } = await news(
      store,
      { real: status(NOW), paper: status(NOW), b00001: ended },
      JSON.stringify({ memory: "", server: null }),
      NOW,
      bots
    )
    expect(messages).toMatchObject([
      {
        id: "b00001-ended-m1b00001",
        subject: 'ktrader: the bot "Ether" has ended its run',
      },
    ])
    expect(memory.bots.b00001.endedRun).toBe("m1b00001")
  })
})

describe("messages of Kalshi that come late to the thread of all paper bots", () => {
  it("always reach the owner through the bot `paper`, which nobody can put away", async () => {
    const store = theStore()
    const viewer = await getViewer()
    const made = (id) => ({
      ...{ id, name: id, side: "paper", series: null, share: null },
      ...{ version: null, createdTs: 1 },
    })
    await changeBotList(store, viewer, (bots) =>
      addBot(addBot(bots, made("b00001")), made("b00002"))
    )
    const putPaperAway = changeBotList(store, viewer, (bots) =>
      putAway(bots, "paper", NOW)
    )
    await expect(putPaperAway).rejects.toThrow("stays on the list")
    const bots = await watchedBots(store)
    expect(bots.map(({ id }) => id)).toEqual(["real", "paper"])
    const spell = {
      sinceTs: NOW - 1_020 * SECOND,
      lastTs: NOW,
      lateMs: 1_020 * SECOND,
      worstMs: 35_000,
      busy: 99,
      processor: 48,
    }
    const lateMessages = { longestPauseMs: 9_000, spell }
    const { messages } = await news(
      store,
      { real: status(NOW), paper: status(NOW, { lateMessages }) },
      JSON.stringify({ memory: "", server: null }),
      NOW,
      bots
    )
    expect(messages).toMatchObject([
      { subject: "ktrader: the paper bot hears Kalshi late" },
    ])
  })
})

describe("how fast the bots are", () => {
  it("comes from their status, and is null for a bot that says nothing about it", () => {
    const speed = {
      sinceTs: NOW,
      day: { index: { count: 3, middleMs: 400, slowMs: 2_100 } },
    }
    expect(speedOf({ real: status(NOW, { speed }), paper: null })).toEqual({
      real: speed,
      paper: null,
    })
    expect(speedOf({ real: null, paper: status(NOW) }).paper).toBeNull()
  })
})

describe("how far the server's clock is off", () => {
  it("comes from the status of either bot, and is null while the clocks agree", () => {
    const off = status(NOW, { clockGapMs: -2_000 })
    expect(clockGapOf({ real: null, paper: off })).toBe(-2_000)
    expect(clockGapOf({ real: off, paper: off })).toBe(-2_000)
    expect(clockGapOf({ real: status(NOW), paper: null })).toBeNull()
  })
})

describe("the messages", () => {
  const server = { boot: "one", place: "a", restarts: 0 }
  const real = async () => ({ ...(await getViewer()), side: "real" })
  const on = (runId, changes = {}) =>
    status(NOW, {
      runId,
      state: "running",
      mode: "live",
      armedUntil: null,
      ...changes,
    })
  /** One look at the bot with real money. Answers with the memory as the server keeps it. */
  async function look(store, given, memory = "") {
    await writeBotStatus(store, await real(), given)
    const statuses = {
      real: await readBotStatus(store, await real()),
      paper: null,
    }
    const input = JSON.stringify({ memory, server })
    const answer = await news(store, statuses, input, NOW)
    return { ...answer, memory: JSON.stringify(answer.memory) }
  }

  it("say why a run ended, from the signal log, when the next one is on already", async () => {
    const store = theStore()
    const first = await look(store, on("m1"))
    expect(first.messages).toEqual([])
    const signals = await appendStop(
      store,
      "m1",
      "unknown_order",
      "It got lost."
    )
    const { messages } = await look(store, on("m2", { signals }), first.memory)
    expect(messages).toHaveLength(1)
    expect(messages[0]?.text).toContain("It got lost.")
  })

  it("say nothing when the owner starts the bot again after an end", async () => {
    const store = theStore()
    const first = await look(store, on("m1"))
    const ended = await look(
      store,
      on("m1", { state: "halted", stopReason: "total_loss", note: "Lost." }),
      first.memory
    )
    expect(ended.messages).toHaveLength(1)
    await leaveLearning(store, NOW)
    await armBot(store, await real(), NOW + SECOND, null)
    expect((await look(store, on("m2"), ended.memory)).messages).toEqual([])
  })

  async function appendStop(store, runId, reason, note) {
    const entry = chainSignal(NO_SIGNALS, {
      kind: "stop",
      ts: NOW,
      runId,
      reason,
      note,
    })
    await appendSignals(store, await real(), [entry])
    return { seq: entry.seq, hash: entry.hash }
  }
})
