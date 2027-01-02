import { FILED_AT_ONCE } from "@ktrader/capabilities/approval"
import { chartInput } from "@ktrader/capabilities/chart"
import {
  type CapabilityName,
  isChange,
  NAMES,
} from "@ktrader/capabilities/registry"
import { EXAMPLE } from "@ktrader/core/models/testing"
import { defaultPlan } from "@ktrader/core"
import { market } from "@ktrader/core/sim/testing"
import { readBotControl, readOwnTrades, writeBotStatus } from "@ktrader/db"
import { saveBooksCheck } from "@ktrader/db/books-check"
import { candidateSeriesOf } from "@ktrader/live/candidate-door"
import { saveFirstDays } from "@ktrader/live/testing/candidate-days"
import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  botStatus,
  NOW,
  OWNER,
  type TestTools,
  testTools,
} from "../testing/tools"
import { invokeWithWhy as invoke } from "../testing/invoke"

import { huesOf, unitOf } from "./charts"
import { CHANGES as CHANGERS } from "./handlers"
import { type Asker, forModel, invoke as sendAsIs } from "./invoke"
import { readApprovals } from "./store"

const REAL = { ...OWNER, side: "real" } as const
const PAPER = { ...OWNER, side: "paper" } as const

let tools: TestTools
let asker: Asker
beforeEach(async () => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "app", conversation: "talk" }
  await writeBotStatus(tools.store, REAL, botStatus("live"))
  await writeBotStatus(tools.store, PAPER, {
    ...botStatus("paper"),
    paperRecord: null,
  })
  // A candidate can name a series once a day of it is saved.
  await saveFirstDays(tools.store)
})

const isOn = async (): Promise<boolean> =>
  (await readBotControl(tools.store, REAL)).control.enabled

/** A price that the owner noted. */
const NOTE = {
  ticker: "KXBTC15M-26DEC281430-30",
  contract: "yes",
  cents: 40,
} as const
const noted = async (): Promise<number> =>
  (await readOwnTrades(tools.store, REAL))?.length ?? 0

describe("a change", () => {
  it("happens at once, however it is asked for, and is written down", async () => {
    for (const via of ["app", "mcp", "cli", "http"] as const) {
      const start = { bot: "real", minutes: null }
      expect(await invoke("bot_start", start, { ...asker, via })).toMatchObject(
        {
          ok: true,
          value: {
            kind: "done",
            value: { done: "Started the bot with real money." },
            approval: { state: "done", via },
          },
        }
      )
      expect(await isOn()).toBe(true)
      const stop = await invoke("bot_stop", { bot: "real" }, { ...asker, via })
      expect(stop).toMatchObject({ value: { kind: "done" } })
      expect(await isOn()).toBe(false)
    }
    const list = await readApprovals(tools.store, OWNER)
    expect(list).toHaveLength(8)
    for (const one of list)
      expect(one).toMatchObject({ state: "done", answeredBy: null })
  })

  it("does not happen when it cannot be written down", async () => {
    await tools.store.write("agent/owner/approvals.json", "not json")
    await expect(invoke("bot_start", { bot: "real" }, asker)).rejects.toThrow(
      /Repair/
    )
    expect(await isOn()).toBe(false)
  })

  it("says why when it was not made", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined)
    // The list of changes can be written, and what the bot reads cannot.
    const swap = tools.store.compareAndSwap.bind(tools.store)
    vi.spyOn(tools.store, "compareAndSwap").mockImplementation((...sent) =>
      sent[0].startsWith("agent/")
        ? swap(...sent)
        : Promise.reject(new Error("no answer"))
    )
    const answer = await invoke("bot_start", { bot: "real" }, asker)
    expect(answer).toMatchObject({
      ok: false,
      refusal: {
        reason: "not_done",
        error: expect.stringMatching(/\.$/) as string,
      },
    })
    expect(await isOn()).toBe(false)
    quiet.mockRestore()
  })

  it("is not open to another account", async () => {
    const warned = vi.spyOn(console, "warn").mockReturnValue()
    const viewer = {
      userId: "someone",
      role: "member" as const,
      accountId: "someones",
    }
    const answer = await invoke(
      "bot_start",
      { bot: "real" },
      { ...asker, viewer }
    )
    expect(answer.ok).toBe(false)
    expect(await isOn()).toBe(false)
    // A refused change leaves its line, and a refused read none.
    await invoke("bot_status", { bot: "real" }, { ...asker, viewer })
    expect(warned.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual(
      [
        expect.objectContaining({
          event: "request_refused",
          reason: "not_allowed",
          account: "someones",
        }),
      ]
    )
    warned.mockRestore()
  })
})

describe("a change that nobody waits for any more", () => {
  const TOO_LATE = { ok: false, refusal: { reason: "too_late" } }
  let gone: AbortController
  beforeEach(() => {
    gone = new AbortController()
    asker = { ...asker, over: gone.signal }
  })
  const start = () => invoke("bot_start", { bot: "real" }, asker)
  /** Nobody waits any more once a document whose text has `words` is written. */
  const leaveAt = (words: string) => {
    const swap = tools.store.compareAndSwap.bind(tools.store)
    vi.spyOn(tools.store, "compareAndSwap").mockImplementation(
      (name, body, etag) => {
        if (new TextDecoder().decode(body as Uint8Array).includes(words))
          gone.abort()
        return swap(name, body, etag)
      }
    )
  }

  it("does not begin, and is not written down", async () => {
    const { listedBot } = tools
    tools.listedBot = (id) => {
      gone.abort()
      return listedBot(id)
    }
    expect(await start()).toMatchObject(TOO_LATE)
    expect(await isOn()).toBe(false)
    expect(await readApprovals(tools.store, OWNER)).toEqual([])
  })

  it("does not begin either once it is written down, and the entry says that nobody carried it out", async () => {
    leaveAt('"state":"waiting"')
    expect(await start()).toMatchObject(TOO_LATE)
    expect(await isOn()).toBe(false)
    expect(await readApprovals(tools.store, OWNER)).toMatchObject([
      { state: "waiting", claim: null },
    ])
  })

  it("comes to its end once it has begun, and keeps the function alive until then", async () => {
    leaveAt('"state":"running"')
    const answer = start()
    await vi.waitFor(() => expect(tools.goingOn).toHaveLength(1))
    await Promise.all(tools.goingOn)
    expect(await isOn()).toBe(true)
    expect(await readApprovals(tools.store, OWNER)).toMatchObject([
      { state: "done" },
    ])
    expect(await answer).toMatchObject({ ok: true })
  })
})

describe("a change to what is saved", () => {
  it("happens at once too, however it is asked for", async () => {
    for (const via of ["app", "mcp", "cli", "http"] as const)
      expect(
        await invoke("own_price_save", NOTE, { ...asker, via })
      ).toMatchObject({
        ok: true,
        value: { kind: "done", approval: { state: "done", via } },
      })
    expect(await noted()).toBeGreaterThan(0)
  })

  it("does not happen when what it rests on changes on the way", async () => {
    const change = CHANGERS.own_price_save
    const prepare = change.prepare.bind(change)
    let times = 0
    vi.spyOn(change, "prepare").mockImplementation(async (...sent) => {
      const plan = await prepare(...sent)
      return plan.ok && ++times === 2
        ? { ...plan, value: { ...plan.value, summary: "Something else." } }
        : plan
    })
    const answer = await invoke("own_price_save", NOTE, asker)
    vi.restoreAllMocks()
    expect(answer).toMatchObject({ ok: false, status: 409 })
    expect(!answer.ok && answer.refusal.error).toMatch(/has changed/)
    expect(await noted()).toBe(0)
  })

  it("is not open to another account", async () => {
    const viewer = {
      userId: "someone",
      role: "member" as const,
      accountId: "someones",
    }
    expect(
      (await invoke("own_price_save", NOTE, { ...asker, viewer })).ok
    ).toBe(false)
  })

  it("says so when nobody knows what came of it, and does not run it again", async () => {
    const start = vi.fn(() => Promise.reject(new Error("no answer")))
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const broken = { ...asker, tools: { ...tools, startJob: start } }
    const answer = await invoke("job_run", { job: "news" }, broken)
    expect(!answer.ok && answer.refusal.error).toMatch(/may or may not/)
    expect(await readApprovals(tools.store, OWNER)).toMatchObject([
      { capability: "job_run", state: "failed" },
    ])
    expect(start).toHaveBeenCalledTimes(1)
    quiet.mockRestore()
  })
})

it("says on the card what a change is about", async () => {
  await invoke("bot_start", { bot: "real", minutes: null }, asker)
  const [card] = await readApprovals(tools.store, OWNER)
  expect(card?.summary).toContain("real money")
  expect(card?.details.map(({ label }) => label)).toEqual(
    expect.arrayContaining(["Money", "Strategy", "Rule"])
  )
  expect(JSON.stringify([card?.summary, card?.details])).not.toMatch(
    /undefined|NaN|null/
  )
})

describe("the list of changes", () => {
  interface Page {
    older: string | null
    approvals: { id: string; state: string }[]
  }
  const readPage = async (before: string | null): Promise<Page> => {
    const answer = await invoke("approvals_list", { before }, asker)
    if (!answer.ok) throw new Error(answer.refusal.error)
    return answer.value.value as Page
  }
  const startAndStop = async (times: number): Promise<void> => {
    for (let n = 0; n < times; n++) {
      await invoke("bot_start", { bot: "real", minutes: null }, asker)
      await invoke("bot_stop", { bot: "real" }, asker)
    }
  }

  it("still has the first change after 150 more, and each one once", async () => {
    let now = NOW
    vi.spyOn(tools, "now").mockImplementation(() => ++now)
    await invoke("own_price_save", NOTE, asker)
    const [first] = await readApprovals(tools.store, OWNER)
    await startAndStop(75)
    const pages: Page[] = []
    do pages.push(await readPage(pages.at(-1)?.older ?? null))
    while (pages.at(-1)?.older)
    const all = pages.flatMap(({ approvals }) => approvals)
    expect(all).toHaveLength(151)
    expect(new Set(all.map(({ id }) => id)).size).toBe(151)
    expect(all.at(-1)).toMatchObject({ id: first?.id, state: "done" })
    // Newest first, so nobody has to walk through the record for the last one.
    const list = await readApprovals(tools.store, OWNER)
    expect(all[0]?.id).toBe(list.at(-1)?.id)
    expect(list.length).toBeLessThan(2 * FILED_AT_ONCE)
  })

  it("lets two changes at the same moment both happen", async () => {
    const answers = await Promise.all(
      [40, 41].map((cents) =>
        invoke("own_price_save", { ...NOTE, cents }, asker)
      )
    )
    expect(answers.map(({ ok }) => ok)).toEqual([true, true])
    expect(await readApprovals(tools.store, OWNER)).toMatchObject([
      { state: "done" },
      { state: "done" },
    ])
  })

  it("stops a bot although the record cannot be written, and says so in the log", async () => {
    await startAndStop(FILED_AT_ONCE - 1)
    await invoke("bot_start", { bot: "real", minutes: null }, asker)
    const loud = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const swap = tools.store.compareAndSwap.bind(tools.store)
    const broken = vi
      .spyOn(tools.store, "compareAndSwap")
      .mockImplementation((...sent) =>
        sent[0].includes("/changes/")
          ? Promise.reject(new Error("no answer"))
          : swap(...sent)
      )
    expect(await invoke("bot_stop", { bot: "real" }, asker)).toMatchObject({
      ok: true,
    })
    expect(await isOn()).toBe(false)
    expect(loud.mock.calls.flat().join()).toContain("filing the older changes")
    expect((await readPage(null)).approvals).toHaveLength(2 * FILED_AT_ONCE)
    loud.mockRestore()
    broken.mockRestore()
  })

  it("says so when there is no such page", async () => {
    expect(
      await invoke("approvals_list", { before: "../approvals" }, asker)
    ).toMatchObject({ ok: false, status: 404 })
  })
})

/** One request for each capability that changes something, that this bench can carry out or refuses in words. */
const CHANGES: Partial<Record<CapabilityName, [object, RegExp | null]>> = {
  bot_start: [{ bot: "paper", minutes: 30 }, null],
  bot_stop: [{ bot: "paper", sells: true }, null],
  bot_set_limits: [{ bot: "paper", limits: { maxOpenOrders: 3 } }, null],
  bot_set_money: [
    { bot: "paper", sizing: { kind: "contracts", contracts: 5 } },
    null,
  ],
  bot_set_kalshi_account: [{ bot: "real", subaccount: 3 }, /older version/],
  bot_start_paper_run: [{}, null],
  bot_start_over: [{ strategy: "saved:none" }, /no strategy/],
  bot_assign_strategy: [{ bot: "real", strategy: "saved:none" }, /no strategy/],
  bot_assign_strategies: [
    {
      bot: "real",
      strategies: [
        { strategy: "saved:none", markets: [{ series: "KXBTC15M" }] },
      ],
    },
    /no strategy/,
  ],
  bot_clear_order: [{ bot: "real", clientId: "x" }, /no order that got lost/],
  bot_move: [{ commit: "b".repeat(40) }, /./],
  bot_run_delete: [{ runId: "gone" }, /No database/],
  // The server of this bench runs a program from before the list.
  bot_create: [
    {
      name: "Mine",
      money: "paper",
      strategies: [
        { strategy: "version:above-98@1", markets: [{ series: "KXBTC15M" }] },
      ],
    },
    /older version/,
  ],
  bot_rename: [{ bot: "paper", name: "Mine" }, null],
  bot_shares_set: [{ shares: [{ bot: "real", percent: 100 }] }, null],
  bot_put_away: [{ bot: "paper" }, /first two bots/],
  own_price_save: [
    { ticker: "KXBTC15M-26DEC281430-30", contract: "yes", cents: 40 },
    null,
  ],
  settings_save: [{ mailWhenInDoubt: true }, null],
  // No provider has a key here.
  agent_settings_save: [{ effort: "high" }, /has no key/],
  job_run: [{ job: "news" }, null],
  search_set: [{ minutesADay: 30 }, null],
  rule_commit: [{ name: "Mine", rule: defaultPlan().rule }, null],
  rule_delete: [{ ruleId: "gone" }, /no saved rule/],
  strategy_delete: [{ strategies: ["version:learned-odds@2"] }, null],
  strategy_restore: [{ strategies: ["version:gone@1"] }, /not there any more/],
  gap_scan_switch: [{ isOn: true }, null],
  factory_set: [{ isOn: true }, null],
  variable_model_save: [{ model: EXAMPLE }, null],
  // `factory.test.ts` has a database for them.
  factory_take: [{}, /No database/],
  factory_report: [
    { id: "test:a", how: "done", cost: 0, usage: 0 },
    /No database/,
  ],
  factory_write: [{ lines: [{}] }, /No database/],
  // `server/sharing/sharing.test.ts` has users and a database for these. The owner has other bots.
  strategy_share: [
    {
      ...{ strategy: "above-98@1", isForAll: true },
      ...{ name: "Calm river", explanation: "It waits." },
    },
    /No database/,
  ],
  shared_strategy_start: [{ id: "none" }, /does not include/],
  shared_strategy_stop: [{}, /does not include/],
  backtest_look: [{ ruleId: "gone", dataset: "gone" }, /no saved rule/],
  candidate_write: [
    {
      rule: defaultPlan().rule,
      // A series that a candidate can name. Not every kept one is: `CandidateSeries`.
      series: candidateSeriesOf("updown", () => true)
        .open.slice(0, 1)
        .map(({ series }) => series),
      claim: "It earns more than it pays.",
    },
    null,
  ],
  watch_judge: [
    {
      ...{ sign: "gap", series: "eth-15m", day: "2027-01-05" },
      ...{ verdict: "false", why: "The trades went on." },
    },
    /did not ring on that day/,
  ],
  // `experiments.test.ts` has a database for them.
  experiment_register: [
    {
      id: "sample-exit-65",
      title: "A sample exit",
      question: "Does it earn?",
      hypothesis: "It earns 1 cent a contract.",
      subject: "sample-rule",
      variation: { exit: 65 },
      data: { source: "made-up books" },
    },
    /No database/,
  ],
  experiment_record_result: [
    { id: "sample-exit-65", status: "running" },
    /No database/,
  ],
  experiment_plan_revise: [
    { id: "sample-exit-65", killIf: "It earns less." },
    /No database/,
  ],
  experiment_reading_add: [
    {
      ...{ id: "sample-exit-65", kind: "learn", metric: "net" },
      ...{ unit: "cents", value: 1, runUrl: "run-1" },
    },
    /No database/,
  ],
  experiment_steps_set: [{ id: "sample-exit-65", done: [1] }, /No database/],
  experiment_run_start: [
    { id: "sample-exit-65", program: "notes/sample/run.py" },
    /No database/,
  ],
  strategy_register: [
    {
      ...{ id: "sample", name: "A sample", thesis: "It pays." },
      contractTypeId: "test-15m",
    },
    /No database/,
  ],
  strategy_version_add: [
    { strategyId: "sample", name: "The first", body: {} },
    /No database/,
  ],
  strategy_version_publish: [{ versionId: "sample@1" }, /No database/],
  strategy_retire: [{ id: "sample", why: "It lost." }, /No database/],
  experiment_import: [
    {
      marks: [
        {
          id: "sample-exit-65",
          imported: { file: "notes/old.md", line: 3, date: "2026-12-01" },
        },
      ],
    },
    /No database/,
  ],
  // `artifacts.test.ts` makes some.
  artifact_create: [
    {
      ...{ title: "A report", kind: "other" },
      blocks: [
        {
          ...{ type: "figures", source: { tool: "bot_start" } },
          items: [{ label: "A number", field: "n" }],
        },
      ],
    },
    /^Block 1: /,
  ],
  artifact_revise: [
    { id: "gone", blocks: [{ type: "text", text: "Words." }] },
    /no report with this id/,
  ],
  artifact_rename: [{ id: "gone", title: "New" }, /no report with this id/],
  artifact_delete: [{ id: "gone" }, /no report with this id/],
  // `statement.test.ts` makes one.
  statement_save: [{}, /not connected|key/],
  statement_entries_add: [
    {
      entries: [
        { day: "2026-02-31", kind: "interest", amount: "1", note: "Monthly" },
      ],
    },
    /no day 2026-02-31/,
  ],
  statement_entry_remove: [{ id: "entered:gone" }, /No line with this id/],
  // `coding.test.ts` has a server for them.
  coding_start: [{ title: "Fix it", task: "Fix it." }, /no server/],
  coding_send: [{ id: "abcd1234", text: "Go on." }, /no server/],
  coding_stop: [{ id: "abcd1234" }, /no server/],
  // `sessions.test.ts` has sessions for these.
  session_archive: [{ kind: "chat", id: "gone" }, /not there any more/],
  session_topic_set: [
    { kind: "chat", id: "gone", topic: "app" },
    /not there any more/,
  ],
  session_delete: [{ kind: "coding", id: "gone" }, /no server/],
  conversation_branch: [{ id: "gone", turn: "t1" }, /not there any more/],
  // `issues.test.ts` has a server for them.
  issue_create: [
    { repository: "macanderson/ktrader-data", title: "A test", body: "" },
    /no way to GitHub/,
  ],
  issue_update: [
    { repository: "macanderson/ktrader-data", number: 1, state: "closed" },
    /no way to GitHub/,
  ],
  issue_comment: [
    { repository: "macanderson/ktrader-data", number: 1, body: "Done." },
    /no way to GitHub/,
  ],
  // `users.test.ts` has users, and a chat in which the owner asks.
  user_add: [
    { firstName: "Ruth", email: "ruth@example.com" },
    /Only the super user/,
  ],
  user_invite_again: [{ id: "gone" }, /Only the super user/],
  user_rename: [{ id: "gone", firstName: "Ruth" }, /Only the super user/],
  user_switch_off: [{ id: "gone" }, /Only the super user/],
  user_switch_on: [{ id: "gone" }, /Only the super user/],
}

describe("every capability", () => {
  it.each(NAMES.filter(isChange))(
    "%s happens in plain words, or says why it cannot",
    async (name) => {
      const [input, refusal] = CHANGES[name] ?? [{}, null]
      const answer = await invoke(name, input, asker)
      if (refusal) {
        expect(answer.ok).toBe(false)
        expect(!answer.ok && answer.refusal.error).toMatch(refusal)
        return
      }
      // Saved things need a database and the paper run a newer bot. This bench has neither.
      const LACKING = /database|older version/
      const [one] = await readApprovals(tools.store, OWNER)
      expect(one).toMatchObject({ capability: name, answeredBy: null })
      expect(one?.outcome).toMatch(/\.$/)
      if (answer.ok) expect(answer.value.kind).toBe("done")
      else expect(answer.refusal.error).toMatch(LACKING)
    }
  )

  const INPUTS: Partial<Record<CapabilityName, object>> = {
    artifact_read: { id: "gone" },
    market_read: { ticker: "KXBTC15M-26DEC281430-30" },
    strategy_read: { strategy: "saved:none" },
    bot_status: { bot: "real" },
    bot_history: { bot: "paper" },
    bot_activity: { bot: "paper" },
    bot_report: { bot: "paper" },
    bot_positions: { bot: "paper" },
    bot_delays: { bot: "paper" },
    bot_capture: { bot: "paper" },
    bot_review: { bot: "paper" },
    bot_ledger: { bot: "paper" },
    strategy_runs: { strategy: "version:above-98@1" },
    journal_read: {},
    chart_draw: {
      title: "Bitcoin",
      minutes: 60,
      panes: [{ series: [{ data: "coin_price" }] }],
    },
    backtest_run: { dataset: "gone", rule: defaultPlan().rule },
    backtest_result: { run: "gone" },
    coding_read: { id: "abcd1234" },
    conversation_read: { id: "gone" },
    experiment_read: { id: "sample-exit-65" },
    arxiv_search: { search: "all:odds" },
    web_search: { search: "bitcoin price data" },
    web_read: { url: "https://example.com/", question: "What is it?" },
    issues_list: { repository: "macanderson/ktrader" },
    issue_read: { repository: "macanderson/ktrader", number: 1 },
    variable_model_read: { hash: "0".repeat(64) },
  }
  it.each(NAMES.filter((name) => !isChange(name)))(
    "%s answers, or says why it cannot",
    async (name) => {
      const answer = await invoke(name, INPUTS[name] ?? {}, asker)
      if (!answer.ok) {
        expect(answer.refusal.reason, answer.refusal.error).not.toBe(
          "bad_input"
        )
        expect(answer.refusal.error).toMatch(/\.$/)
        return
      }
      const text = forModel(name, answer.value)
      expect(text).not.toMatch(/undefined|NaN/)
      expect(await readApprovals(tools.store, OWNER)).toEqual([])
    }
  )

  it("names the day up to which Kalshi agrees with a bot's results, and both sides of what differs", async () => {
    const day = {
      ...{ comparedTs: tools.now(), orders: 1, markets: 1, runs: 1 },
      ...{ unfollowed: 0, waiting: 0, totals: null, differences: [], more: 0 },
    }
    await saveBooksCheck(tools.store, REAL, {
      days: [
        { ...day, day: "2026-12-26" },
        {
          ...day,
          day: "2026-12-27",
          differences: [
            {
              ...{ kind: "fee", ticker: "SOME-MARKET", orderId: "o-1" },
              ...{ booked: 10_000, kalshi: 20_000 },
            },
            {
              ...{ kind: "profit", ticker: null, orderId: null, runId: "r1" },
              ...{ booked: 6_000_000, kalshi: -4_000_000 },
            },
          ],
        },
      ],
    })
    expect(await invoke("bot_history", { bot: "real" }, asker)).toMatchObject({
      value: {
        kind: "done",
        value: {
          checkedAgainstKalshi: {
            summary:
              "These books agree with the account at Kalshi up to Dec 26. Dec 27 differs.",
            agreesThrough: "2026-12-26",
            comparedThrough: "2026-12-27",
            daysThatDiffer: ["2026-12-27"],
            days: [
              { day: "2026-12-27", found: "2 differences" },
              { day: "2026-12-26", found: "Both sides agree" },
            ],
            differences: [
              {
                ...{ day: "2026-12-27", market: "SOME-MARKET", order: "o-1" },
                ...{ what: "Fee", ktrader: "$0.01", kalshi: "$0.02" },
                run: null,
              },
              {
                ...{ day: "2026-12-27", market: null, order: null, run: "r1" },
                what: "Profit of the run on this day",
                ...{ ktrader: "$6.00", kalshi: "−$4.00" },
              },
            ],
          },
        },
      },
    })
  })

  it("reads any coin that is followed, and names them when one is not", async () => {
    const read = vi.spyOn(tools, "history")
    await invoke("coin_history", { coin: "ETH" }, asker)
    expect(read.mock.calls[0]?.[1]).toMatchObject({ name: "Ethereum" })
    for (const name of ["coin_history", "markets_list"])
      expect(await invoke(name, { coin: "ABC" }, asker)).toMatchObject({
        refusal: { error: expect.stringMatching(/BTC, ETH/) as string },
      })
    const event = vi.spyOn(tools.rest, "event")
    await invoke("markets_list", { coin: "ETH" }, asker)
    expect(event.mock.calls[0]?.[0]).toMatch(/^KXETH15M-/)
  })

  it("reads what a contract paid that was settled between yes and no", async () => {
    const ticker = "KXBTC15M-26DEC281430-30"
    const sides = { bid: null, bidQty: 0, ask: null, askQty: 0 }
    const quote = { ...sides, ticker, ts: NOW, last: null }
    const spec = market({ ticker, status: "settled", payout: 5_000 })
    vi.spyOn(tools.rest, "markets").mockResolvedValue([
      { spec, quote, volume: 0, openInterest: 0 },
    ])
    const answer = await invoke("market_read", { ticker }, asker)
    expect(answer).toMatchObject({
      value: { value: { ticker, result: { yesPaidCents: 50 } } },
    })
  })

  it("lists every hourly event that is open, also the one of 5 PM", async () => {
    // 2:22 PM in New York on a Monday.
    vi.spyOn(tools, "now").mockReturnValue(Date.parse("2026-12-28T19:22:30Z"))
    const event = vi.spyOn(tools.rest, "event")
    await invoke(
      "markets_list",
      { coin: "BTC", kind: "above", events: 3 },
      asker
    )
    expect(event.mock.calls.map(([ticker]) => ticker)).toEqual([
      "KXBTCD-26DEC2815",
      "KXBTCD-26DEC2817",
      "KXBTCD-27JAN0117",
    ])
  })

  it("says what is wrong with an input", async () => {
    const answer = await invoke("bot_start", { side: "both" }, asker)
    expect(answer).toMatchObject({
      ok: false,
      refusal: { reason: "bad_input" },
    })
    expect((await invoke("nothing", {}, asker)).ok).toBe(false)
    expect((await invoke("toString", {}, asker)).ok).toBe(false)
  })
})

describe("a chart", () => {
  const draw = async (asks: object) => {
    const answer = await invoke("chart_draw", asks, asker)
    if (!answer.ok) return answer.refusal.error
    return answer.value.value
  }

  it("has an average from its first bar on, from what came before", async () => {
    const chart = (await draw({
      title: "Bitcoin with its average",
      minutes: 60,
      barMinutes: 1,
      panes: [
        {
          series: [
            { data: "coin_price", style: "candles" },
            { data: "coin_average", bars: 20 },
          ],
        },
        { series: [{ data: "coin_rsi", bars: 14 }] },
      ],
    })) as {
      panes: {
        levels: object[]
        series: { points?: { ts: number; value: number | null }[] }[]
      }[]
    }
    const average = chart.panes[0]?.series[1]?.points ?? []
    expect(average.length).toBeGreaterThan(55)
    expect(average[0]?.value).not.toBeNull()
    expect(average.every(({ ts }) => ts >= NOW - 3_600_000)).toBe(true)
    expect(chart.panes[1]?.levels).toHaveLength(2)
  })

  it("refuses two scales in one pane", async () => {
    expect(
      await draw({
        title: "Mixed",
        minutes: 60,
        panes: [
          {
            series: [
              { data: "coin_price" },
              { data: "bot_profit", bot: "real" },
            ],
          },
        ],
      })
    ).toMatch(/Give each its own pane/)
  })

  it("says so when there is nothing to draw", async () => {
    expect(
      await draw({
        title: "Contract",
        minutes: 60,
        panes: [{ series: [{ data: "contract_price", ticker: "KXETH15M-X" }] }],
      })
    ).toMatch(/nothing to draw/)
  })

  it("is not repeated to the model point by point", async () => {
    const asks = chartInput.parse({
      title: "Bitcoin",
      minutes: 1_440,
      panes: [{ series: [{ data: "coin_price" }] }],
    })
    const answer = await invoke("chart_draw", asks, asker)
    if (!answer.ok) throw new Error(answer.refusal.error)
    expect(forModel("chart_draw", answer.value).length).toBeLessThan(2_000)
  })
})

describe("the colours and units of a pane", () => {
  it("never puts two coins on one scale", () => {
    const price = { data: "coin_price", style: "line" } as const
    expect(unitOf([{ ...price, coin: "BTC" }])).toBe("dollars")
    expect(
      unitOf([
        { ...price, coin: "BTC" },
        { ...price, coin: "ETH" },
      ])
    ).toBeNull()
  })

  it("gives every line its own, and Kalshi and ktrader always theirs", () => {
    expect(
      huesOf([
        { data: "contract_price", style: "candles" },
        { data: "blended_odds" },
        { data: "ktrader_odds" },
        { data: "kalshi_odds" },
      ])
    ).toEqual(["sign", "line-1", "main", "kalshi"])
    expect(huesOf([{ data: "coin_price" }, { data: "coin_bands" }])).toEqual([
      "main",
      "line-1",
    ])
  })

  it("counts odds in percent, and in cents beside a price", () => {
    const odds = { data: "ktrader_odds", ticker: "T", style: "line" } as const
    const price = {
      data: "contract_price",
      ticker: "T",
      style: "candles",
    } as const
    expect(unitOf([odds])).toBe("percent")
    expect(unitOf([price, odds])).toBe("cents")
    expect(
      unitOf([
        odds,
        { data: "coin_volatility", coin: "BTC", bars: 5, style: "line" },
      ])
    ).toBeNull()
  })
})

it("makes no change for an agent that does not say why", async () => {
  const answer = await sendAsIs("bot_start", { bot: "paper" }, asker)
  expect(answer).toMatchObject({ refusal: { reason: "bad_input" } })
  expect(!answer.ok && answer.refusal.error).toMatch(
    /^reason: Say why you make this change.*\nexpected: Say what you expect/
  )
  expect(await readApprovals(tools.store, OWNER)).toEqual([])
})
