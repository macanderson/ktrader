/**
 * No code path changes or removes a line of a record: every way in that writes one is used
 * here, by a person and by each kind of agent, over a store that looks at every write.
 */
import { isChange, NAMES } from "@ktrader/capabilities/registry"
import { defaultPlan } from "@ktrader/core"
import { type DocumentStore, writeBotStatus } from "@ktrader/db"
import { beforeEach, expect, it } from "vitest"

import { commandRecord, readCommands } from "../../app/api/bot/audit"
import { sendCommand } from "../../app/api/bot/service"
import { changeBots } from "../../app/api/bots/changes"
import { listRecord } from "../../app/api/bots/list-log"
import { commit } from "../../lib/backtest/server/service"
import type { Asker } from "../capabilities/invoke"
import { readApprovals } from "../capabilities/store"
// An agent says why with every change. These tests are about the record, so one is given for them.
import { invokeWithWhy as invoke } from "../testing/invoke"
import { botStatus, OWNER, type TestTools, testTools } from "../testing/tools"

import {
  accountRecord,
  hasOtherRecord,
  isOnRecord,
  ON_RECORD,
  recorded,
} from "./account"
import { checkRecord, LINES_ON_A_PAGE } from "./record"

const PAPER = { ...OWNER, side: "paper" } as const
const isRecord = (name: string): boolean => name.includes("-record/")
const isPage = (name: string): boolean => /\/\d{9}\.json$/.test(name)

type Lines = { lines: unknown[] }
const linesIn = (body: string | Uint8Array | null | undefined): unknown[] =>
  body === null || body === undefined
    ? []
    : (
        JSON.parse(
          typeof body === "string" ? body : new TextDecoder().decode(body)
        ) as Lines
      ).lines

/** Fails at once when a write would change or remove a line that is there. */
function watched(store: DocumentStore): DocumentStore {
  return {
    ...store,
    async compareAndSwap(name, body, expected) {
      if (isRecord(name) && isPage(name)) {
        const before = linesIn((await store.read(name))?.body)
        const after = linesIn(body as string)
        expect(after.slice(0, before.length)).toEqual(before)
        expect(after.length).toBe(before.length + 1)
        expect(after.length).toBeLessThanOrEqual(LINES_ON_A_PAGE)
      }
      return store.compareAndSwap(name, body, expected)
    },
    write(name, body) {
      expect(isRecord(name), `write ${name}`).toBe(false)
      return store.write(name, body)
    },
    remove(names) {
      for (const name of names)
        expect(isRecord(name), `remove ${name}`).toBe(false)
      return store.remove(names)
    },
  }
}

let tools: TestTools
let bare: TestTools
beforeEach(async () => {
  bare = testTools()
  const store = watched(bare.store)
  const bot: TestTools["bot"] = async (side) => ({
    ...(await bare.bot(side)),
    store,
  })
  tools = {
    ...bare,
    store,
    bot,
    listedBot: async (id) => {
      const found = await bare.listedBot(id)
      return found.ok ? { ok: true, value: { ...found.value, store } } : found
    },
    backtest: { ...bare.backtest, store },
  }
  await writeBotStatus(store, PAPER, {
    ...botStatus("paper"),
    ...{ shares: true, sets: true },
  })
})

it("only adds lines, whoever commands a bot, and says who it was", async () => {
  const ways: Asker[] = (["app", "mcp", "cli", "http"] as const).map((via) => ({
    ...{ viewer: OWNER, tools, via, conversation: null },
    ...(via === "http" && { agentId: "laptop" }),
  }))
  // Enough to fill more than one page.
  for (let round = 0; round < 12; round++) {
    tools.clock.now += 1_000
    const bot = await tools.bot("paper")
    await sendCommand(bot, { kind: "arm", forMs: 3_600_000 }, "page")
    for (const asker of ways) {
      tools.clock.now += 1_000
      await invoke(
        round % 2 ? "bot_start" : "bot_stop",
        { bot: "paper", ...(round % 2 && { minutes: 30 }) },
        asker
      )
    }
    // What is refused is written down too.
    tools.clock.now += 1_000
    await sendCommand(bot, { kind: "clear", clientId: "none" }, "shepherd")
  }
  const folder = commandRecord(PAPER)
  const check = await checkRecord(tools.store, folder)
  expect(check).toMatchObject({ isWhole: true, problem: null })
  expect(check.lines).toBeGreaterThan(LINES_ON_A_PAGE)

  const list = await readCommands(tools.store, PAPER, 6)
  const entries = list.state === "ready" ? list.entries : []
  const agent = (agentId: string) => ({
    caller: { kind: "agent", agentId, change: expect.any(String) as string },
  })
  expect(entries).toMatchObject([
    { by: "shepherd", outcome: { kind: "refused" } },
    { by: "http", ...agent("laptop") },
    { by: "cli", ...agent("cli") },
    { by: "mcp", ...agent("mcp") },
    { by: "app", ...agent("app") },
    { by: "page", caller: { kind: "person", userId: OWNER.userId } },
  ])

  // The newest page has more than 40 lines and fewer than 40 commands: an outcome is no change.
  expect(check.lines - LINES_ON_A_PAGE).toBeGreaterThan(40)
  const read = await invoke(
    "record_read",
    { of: "paper", most: 40 },
    { viewer: OWNER, tools, via: "cli", conversation: null }
  )
  const { changes } = (read.ok ? read.value.value : {}) as {
    changes?: object[]
  }
  expect(changes).toHaveLength(40)
})

it("names the entry of the log of changes that an agent's command belongs to", async () => {
  const asker: Asker = {
    ...{ viewer: OWNER, tools, via: "mcp", conversation: null },
  }
  const answer = await invoke("bot_stop", { bot: "paper" }, asker)
  const change = answer.ok ? answer.value.approval?.id : null
  expect(change).toEqual(expect.any(String))
  expect(await readCommands(tools.store, PAPER, 1)).toMatchObject({
    entries: [{ caller: { kind: "agent", agentId: "mcp", change } }],
  })
})

it("writes down a change of the account by a page and by an agent, and what came of it", async () => {
  const rule = { name: "Mine", rule: defaultPlan().rule }
  await recorded(tools.backtest, "page", "rule_commit", rule, () =>
    commit(tools.backtest, rule)
  )
  const asker: Asker = {
    ...{ viewer: OWNER, tools, via: "cli", conversation: null },
  }
  await invoke(
    "own_price_save",
    { ticker: "KXBTC15M-26DEC281430-30", contract: "yes", cents: 40 },
    asker
  )
  await expect(
    recorded(tools.backtest, "page", "settings_save", {}, () =>
      Promise.reject(new Error("gone"))
    )
  ).rejects.toThrow("gone")
  const read = await invoke("record_read", {}, asker)
  expect(read).toMatchObject({
    ok: true,
    value: {
      value: {
        ...{ of: "account", isWhole: true, lines: 6 },
        changes: [
          { capability: "settings_save", outcome: { kind: "failed" } },
          {
            capability: "own_price_save",
            caller: { kind: "agent", agentId: "cli" },
            outcome: { kind: "done" },
          },
          {
            capability: "rule_commit",
            caller: { kind: "person", userId: OWNER.userId },
          },
        ],
      },
    },
  })
  expect(await invoke("record_read", { of: "paper" }, asker)).toMatchObject({
    value: { value: { of: "paper", isWhole: true, changes: [] } },
  })
})

it("only adds lines for the list of bots, names the agent and finds a line that was changed", async () => {
  const asker: Asker = {
    ...{ viewer: OWNER, tools, via: "http", agentId: "laptop" },
    conversation: null,
  }
  const rename = { kind: "rename", bot: "paper", name: "Mine" }
  await changeBots(await tools.bot("paper"), rename, "page")
  tools.clock.now += 1_000
  const answer = await invoke(
    "bot_rename",
    { bot: "paper", name: "Yours" },
    asker
  )
  const change = answer.ok ? answer.value.approval?.id : null
  expect(change).toEqual(expect.any(String))
  const read = () => invoke("record_read", { of: "bots" }, asker)
  const caller = { kind: "agent", agentId: "laptop", change }
  expect(await read()).toMatchObject({
    value: {
      value: {
        ...{ of: "bots", isWhole: true, lines: 4 },
        changes: [
          { what: "Call Mine Yours.", caller, outcome: "Done." },
          {
            ...{ what: "Call Paper Mine.", outcome: "Done." },
            caller: { kind: "person", userId: OWNER.userId },
          },
        ],
      },
    },
  })
  expect(await invoke("bots_list", {}, asker)).toMatchObject({
    value: { value: { newestChanges: [{ agent: "laptop", change }, {}] } },
  })

  const page = `${listRecord(OWNER)}000000001.json`
  const text = new TextDecoder().decode((await tools.store.read(page))?.body)
  // Past the store that looks at every write, as somebody with the keys would.
  await bare.store.write(page, text.replace("Call Paper Mine.", "Nothing."))
  expect(await read()).toMatchObject({ value: { value: { isWhole: false } } })
})

it("leaves a line with the agent for a change that no page can make, and no field that an older app refuses", async () => {
  const asker: Asker = {
    ...{ viewer: OWNER, tools, via: "http", agentId: "laptop" },
    conversation: null,
  }
  const answer = await invoke("job_run", { job: "minute" }, asker)
  const change = answer.ok ? answer.value.approval?.id : null
  expect(change).toEqual(expect.any(String))
  const read = await invoke("record_read", {}, asker)
  expect(read).toMatchObject({
    value: {
      value: {
        changes: [
          {
            capability: "job_run",
            caller: { kind: "agent", agentId: "laptop", change },
          },
        ],
      },
    },
  })
  expect(
    Object.keys((await readApprovals(tools.store, OWNER))[0] ?? {})
  ).toEqual(expect.not.arrayContaining(["agent", "agentId"]))
})

it("makes a change also when it cannot be written down", async () => {
  const page = `${accountRecord(OWNER)}000000001.json`
  const plain = testTools()
  await plain.store.write(page, "not json")
  let isDone = false
  await recorded(plain.backtest, "page", "settings_save", {}, () => {
    isDone = true
    return Promise.resolve({ ok: true, value: null })
  })
  expect(isDone).toBe(true)
  expect(new TextDecoder().decode((await plain.store.read(page))?.body)).toBe(
    "not json"
  )
})

it("knows its own names", () => {
  expect(NAMES.filter(isOnRecord).sort()).toEqual([...ON_RECORD].sort())
  // Each goes through `sendCommand` or `changeBots`, which write the line.
  expect(
    NAMES.filter((name) => isChange(name) && hasOtherRecord(name)).sort()
  ).toEqual(
    [
      ...["bot_create", "bot_rename", "bot_shares_set", "bot_put_away"],
      ...["bot_start", "bot_stop", "bot_set_limits", "bot_set_money"],
      ...["bot_set_kalshi_account", "bot_start_paper_run", "bot_start_over"],
      ...["bot_assign_strategy", "bot_assign_strategies", "bot_move"],
      "bot_clear_order",
    ].sort()
  )
})
