/**
 * The tests that the Backtest page hands to the server. That they come to what the browser
 * makes of them: `backtests-worker.test.ts`. What the jobs of a program do: `backtests.test.ts`.
 */
import { BOT_REACTION } from "@ktrader/core"
import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import { ruleWith } from "@ktrader/core/sim/testing"
import { DOLLAR, MOST_CASH } from "@ktrader/core/units"
import { jsonDocument } from "@ktrader/db/documents"
import { afterEach, describe, expect, it, vi } from "vitest"

import { checkAccount, FIRST_ACCOUNT } from "../../lib/backtest/account"
import { readSetup } from "../../lib/backtest/server/service"
import {
  publishSample,
  SAMPLE_DATASET,
  sampleDays,
} from "../../lib/backtest/testing"
import { NOW, OWNER, testTools } from "../testing/tools"

import { readJob, startJob } from "./backtest-jobs"
import { invoke } from "./invoke"

const DAY = 24 * 3_600_000
const SEALED = Date.UTC(2026, 11, 6)
const FIRST = SEALED - 12 * DAY
/** Buys at once in every window, so that each day has trades. */
const RULE = ruleWith({ entry: { kind: "always", side: "yes" } })

/** Made-up days on both sides of 6 December 2026, none of them locked. */
async function bench(id = SAMPLE_DATASET) {
  const tools = testTools()
  const days = sampleDays({ firstDay: FIRST, days: 15, perDay: 12 })
  await publishSample(tools.store, days, SEALED + 30 * DAY, id)
  const context = {
    viewer: OWNER,
    tools: {
      ...tools,
      backtest: { ...tools.backtest, caller: "person" as const },
    },
  }
  const start = {
    ...{ datasetId: id, locked: false, rule: RULE, reaction: BOT_REACTION },
    ...{ from: FIRST, to: FIRST + 15 * DAY },
  } as const
  return {
    ...{ tools, context, start },
    begin: (body: unknown = { start, account: DEFAULT_ACCOUNT }) =>
      startJob(body, context),
    read: (run: string) => readJob(run, context),
    end: () => Promise.all(tools.goingOn),
    /** As an agent asks. */
    ask: (name: string, input: object) =>
      invoke(name, input, {
        ...{ viewer: OWNER, tools, via: "mcp", conversation: null },
      }),
    record: async () => (await readSetup(context.tools.backtest)).datasets[0],
  }
}

afterEach(() => vi.restoreAllMocks())

describe("a test that the page hands to the server", () => {
  it("answers at once, counts, and has the whole result when it is over", async () => {
    const { begin, read, end, record } = await bench()
    const running = {
      ok: true,
      value: {
        ...{ state: "running", run: "id-1" },
        ...{ startedTs: NOW, endsBy: NOW + 800_000 },
      },
    }
    expect(await begin()).toEqual(running)
    expect(await record()).toMatchObject({
      tries: 1,
      runs: [{ id: "id-1", onServer: true, end: null }],
    })
    await end()
    const answer = await read("id-1")
    expect(answer).toMatchObject({
      ok: true,
      value: {
        state: "done",
        page: {
          ticket: { tried: 1, offers: {} },
          result: { rule: RULE, all: { days: 15 } },
          bar: { tries: 1 },
          isSaved: true,
        },
      },
    })
    if (!answer.ok || answer.value.state !== "done") throw new Error("no page")
    expect(answer.value.page.result.trades.length).toBeGreaterThan(100)
    expect(answer.value.page.checks).not.toBeNull()
    expect(await read("id-1")).toEqual(answer)
    expect((await record())?.tries).toBe(1)
  })

  it("takes every account that the form of the page takes", async () => {
    const most = MOST_CASH / DOLLAR
    const { amounts } = FIRST_ACCOUNT
    for (const typed of [
      { start: 0.01 },
      // $2,147.48 is the most that `isCount` lets through.
      { start: 2_148 },
      { start: most },
      { sizing: "dollars", amounts: { ...amounts, dollars: 5_000 } },
      { sizing: "dollars", amounts: { ...amounts, dollars: most } },
      { priorOrders: 3_000_000_000, halfLifeDays: 3_000_000_000 },
    ] as const) {
      const { begin, read, end, start } = await bench()
      // By the share of the account: `RULE` has no odds, which a stake by the edge needs.
      const form = checkAccount({
        ...FIRST_ACCOUNT,
        sizing: "percent",
        ...typed,
      })
      if (!form.ok) throw new Error(JSON.stringify(form.problems))
      const { account } = form
      const name = JSON.stringify(typed)
      expect(await begin({ start, account }), name).toMatchObject({
        ...{ ok: true, value: { state: "running" } },
      })
      await end()
      expect(await read("id-1"), name).toMatchObject({
        value: {
          state: "done",
          page: { result: { account: { settings: account } } },
        },
      })
    }
  })

  it("takes the smallest and the largest trade above $2,147.48 too", async () => {
    const { begin, read, end, start } = await bench()
    const [minTrade, maxTrade] = [3_000 * DOLLAR, MOST_CASH]
    const sizing = { kind: "percent", percent: 50 } as const
    const money = { ...DEFAULT_ACCOUNT.money, sizing, minTrade, maxTrade }
    await begin({
      start,
      account: { ...DEFAULT_ACCOUNT, start: 10_000 * DOLLAR, money },
    })
    await end()
    expect(await read("id-1")).toMatchObject({
      value: {
        state: "done",
        page: { result: { account: { settings: { money } } } },
      },
    })
  })

  it("has the days that a test in the browser has, and no agent gets its result", async () => {
    const id = "btc-15m"
    const { begin, read, end, ask } = await bench(id)
    await begin()
    await end()
    expect(await read("id-1")).toMatchObject({
      value: { page: { result: { all: { days: 15 } } } },
    })
    expect(await ask("backtest_result", { run: "id-1" })).toMatchObject({
      ...{ ok: false, refusal: { reason: "sealed" } },
    })
  })

  it("opens what an agent ran, and hands out nothing of it to an agent but the answer", async () => {
    const { ask, read } = await bench()
    const ran = await ask("backtest_run", {
      ...{ dataset: SAMPLE_DATASET, rule: RULE, lastDays: 3 },
    })
    expect(ran).toMatchObject({ ok: true })
    expect(await read("id-1")).toMatchObject({
      value: {
        state: "done",
        page: { ticket: { run: { id: "id-1" } }, checks: null },
      },
    })
    const answer = JSON.stringify(await ask("backtest_result", { run: "id-1" }))
    expect(answer).toContain('"firstDay"')
    expect(answer).not.toContain('"equity"')
  })

  it("keeps no looks at order books: a run of a bot can be deleted later", async () => {
    const { begin, end, tools } = await bench()
    await begin()
    await end()
    const name = "backtest/owner/answers/id-1.json"
    const kept = await jsonDocument(name, (saved) => saved as object).load(
      tools.store
    )
    expect(kept.value).toMatchObject({ page: { ticket: { tried: 1 } } })
    expect(JSON.stringify(kept.value)).not.toContain('"offers"')
  })

  it("says that only the numbers were kept of a run from before", async () => {
    const { begin, end, read, tools } = await bench()
    await begin()
    await end()
    const name = "backtest/owner/answers/id-1.json"
    const document = jsonDocument(name, (saved) => saved as { page?: unknown })
    const { value } = await document.load(tools.store)
    for (const page of [undefined, { result: "of another time" }]) {
      await document.save(tools.store, { ...value, page })
      expect(await read("id-1")).toMatchObject({
        refusal: { reason: "numbers_only" },
      })
    }
  })

  it("says that it broke off when its time is over", async () => {
    const { begin, end, read, tools } = await bench()
    // Nothing of its end gets into the storage, as when the server is gone.
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await begin()
    vi.spyOn(tools.store, "write").mockRejectedValue(new Error("Down."))
    vi.spyOn(tools.store, "compareAndSwap").mockRejectedValue(
      new Error("Down.")
    )
    await end()
    expect(await read("id-1")).toMatchObject({ value: { state: "running" } })
    tools.clock.now += 800_000
    expect(await read("id-1")).toMatchObject({
      refusal: { reason: "broke_off" },
    })
  })

  it("is refused without counting when it is no test of open days or its money has no form", async () => {
    const { begin, start, record } = await bench()
    for (const body of [
      null,
      {},
      { start },
      { start: { ...start, locked: true }, account: DEFAULT_ACCOUNT },
      { start, account: { ...DEFAULT_ACCOUNT, start: "100" } },
      { start, account: { ...DEFAULT_ACCOUNT, start: -DOLLAR } },
      { start, account: { ...DEFAULT_ACCOUNT, start: 0.5 } },
      { start, account: { ...DEFAULT_ACCOUNT, start: MOST_CASH + 1 } },
      { start, account: { ...DEFAULT_ACCOUNT, money: {} } },
      { start: { ...start, rule: {} }, account: DEFAULT_ACCOUNT },
    ])
      expect(await begin(body), JSON.stringify(body)).toMatchObject({
        ...{ ok: false, status: 400, refusal: { reason: "bad_request" } },
      })
    expect((await record())?.tries).toBe(0)
  })

  it("is not known under an id that no run on the server has", async () => {
    const { read } = await bench()
    for (const run of ["gone", "../../bot/owner/bots", ""])
      expect(await read(run)).toMatchObject({
        ...{ status: 404, refusal: { reason: "no_run" } },
      })
  })
})
