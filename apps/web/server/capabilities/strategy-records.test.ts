/** The strategies of the store and their versions, as an agent registers, changes and reads them. */
import { toBody } from "@ktrader/core/strategy/body"
import { addReading, recordTrial } from "@ktrader/db"
import {
  readingWish,
  RULE,
  trial,
  versionWish,
} from "@ktrader/db/testing/samples"
import { describe, expect, it, vi } from "vitest"

import { labBench, SAMPLE } from "../testing/lab"
import { NOW, OWNER } from "../testing/tools"

import { readApprovals } from "./store"

const bench = labBench()
const { done, told, refused } = bench
const ADD = "strategy_version_add"
const PUBLISH = "strategy_version_publish"
const RETIRE = "strategy_retire"
const HISTORY = "strategy_history_read"

const SAMPLE_STRATEGY = {
  ...{ id: "sample", name: "A sample", thesis: "Made-up markets are kind." },
  contractTypeId: "btc-15m",
}
const version = (cooldown: number, more: object = {}) => ({
  ...{ strategyId: "sample", name: `Waits ${cooldown.toString()}` },
  // A pause says something only of a rule that buys more than once.
  body: toBody(
    { ...RULE, cooldown, maxEntries: cooldown === 0 ? 1 : 2 },
    "btc-15m"
  ),
  ...more,
})

describe("a strategy", () => {
  it("is registered, gets versions, and its history shows them in order", async () => {
    const first = await told("strategy_register", SAMPLE_STRATEGY)
    expect(first.done).toBe(
      'Registered the strategy "sample". It has no version.'
    )
    expect(first.next).toContain('strategy_version_add {"strategyId":"sample"')
    await done("experiment_register", SAMPLE)
    await done(ADD, version(0))
    const second = await told(
      ADD,
      version(5, { parentVersionId: "sample@1", experimentId: SAMPLE.id })
    )
    expect(second.done).toBe("Added sample@2. It is not published.")
    await addReading(bench.test.db, OWNER, readingWish(), NOW)
    await done("experiment_record_result", { id: SAMPLE.id, status: "done" })

    const history = await told(HISTORY, { id: "sample" })
    expect(history).toMatchObject({
      ...{ ...SAMPLE_STRATEGY, payer: null, originExperimentId: null },
      versions: [
        { id: "sample@1", madeFrom: null, published: null, experiments: [] },
        {
          ...{ id: "sample@2", name: "Waits 5", madeFrom: "sample@1" },
          by: "tester",
          inWords: expect.stringMatching(/\w/) as unknown,
          changedFrom: "sample@1",
          changes: [{ part: "How often" }],
          experiments: [
            {
              ...{ id: SAMPLE.id, role: "produced", verdict: "passes" },
              status: "done",
            },
          ],
          results: null,
        },
      ],
    })
    expect(JSON.stringify(history)).not.toContain('"body"')
    // The first version is another than none.
    expect(JSON.stringify(history).match(/"changes"/g)).toHaveLength(1)
    expect(await told(HISTORY, { id: "sample", bodies: true })).toMatchObject({
      versions: [{ body: version(0).body }, { body: version(5).body }],
    })
    // One version alone comes with its body, so that a long history fits into one answer.
    const one = await told(HISTORY, { id: "sample@2" })
    expect(one.versions).toMatchObject([
      { id: "sample@2", body: version(5).body },
    ])
    expect(await refused(HISTORY, { id: "sample@9" })).toMatchObject({
      reason: "no_version",
    })
    expect((await refused(HISTORY, { id: "Sample@0" })).error).toMatch(
      /above-98@2/
    )
    expect(await told(HISTORY, {})).toEqual({
      strategies: [
        {
          ...{ id: "sample", name: "A sample", contractTypeId: "btc-15m" },
          versions: 2,
          newest: { id: "sample@2", name: "Waits 5" },
          published: [],
        },
      ],
    })
  })

  it("has the results of the rule that trades the same, and keeps none of its own", async () => {
    await done("strategy_register", SAMPLE_STRATEGY)
    await done(ADD, version(0))
    await recordTrial(bench.test.db, OWNER, trial())
    const { versions } = await told(HISTORY, { id: "sample" })
    expect(versions).toMatchObject([
      {
        results: {
          backtested: {
            ...{ runs: 1, dataset: "windows" },
            oneContract: expect.stringContaining("120") as unknown,
          },
        },
      },
    ])
  })

  it("sent twice is there once, and each answer says so", async () => {
    const calls: [string, object, RegExp][] = [
      ["strategy_register", SAMPLE_STRATEGY, /registered already/],
      [ADD, version(0), /^sample@1 trades exactly this already/],
      [PUBLISH, { versionId: "sample@1" }, /published already, on 2026-12-28/],
      [RETIRE, { id: "sample@1", why: "It lost." }, /withdrawn already/],
      [RETIRE, { id: "sample", why: "It lost." }, /retired already/],
    ]
    for (const [name, input, words] of calls) {
      await done(name, input)
      const before = await told(HISTORY, { id: "sample" })
      expect((await told(name, input)).done).toMatch(words)
      expect(await told(HISTORY, { id: "sample" })).toEqual(before)
    }
  })

  it("keeps and shows why a version was withdrawn, the first reason and not a later one", async () => {
    await done("strategy_register", SAMPLE_STRATEGY)
    await done(ADD, version(0))
    await done(ADD, version(5))
    await done(PUBLISH, { versionId: "sample@1" })
    await done(RETIRE, { id: "sample@1", why: "It lost." })
    await done(RETIRE, { id: "sample@1", why: "Another reason." })
    const { versions } = await told(HISTORY, { id: "sample" })
    expect(versions).toMatchObject([
      { id: "sample@1", withdrawnWhy: "It lost." },
      { id: "sample@2", withdrawn: null },
    ])
    expect(JSON.stringify(versions)).not.toContain("Another reason.")
  })

  it("is read all the same when the log of changes is damaged, and says so", async () => {
    await done("strategy_register", SAMPLE_STRATEGY)
    await done(ADD, version(0))
    await done(PUBLISH, { versionId: "sample@1" })
    await done(RETIRE, { id: "sample@1", why: "It lost." })
    await bench.tools.store.write("agent/owner/approvals.json", "not json")
    const logged = vi.spyOn(console, "error").mockImplementation(() => null)
    const { versions } = await told(HISTORY, { id: "sample" })
    expect(logged).toHaveBeenCalled()
    logged.mockRestore()
    expect(versions).toMatchObject([
      {
        ...{ id: "sample@1", withdrawnWhy: null },
        withdrawnWhyProblem: expect.stringContaining(
          "could not be read"
        ) as unknown,
      },
    ])
  })

  it("writes each change down with who made it", async () => {
    await done("strategy_register", SAMPLE_STRATEGY)
    await done(ADD, version(0))
    await done(PUBLISH, { versionId: "sample@1" })
    const log = await readApprovals(bench.tools.store, OWNER)
    expect(
      log.map(({ capability, via, state }) => [capability, via, state])
    ).toEqual([
      ["strategy_register", "mcp", "done"],
      [ADD, "mcp", "done"],
      [PUBLISH, "mcp", "done"],
    ])
    // Every published version of ktrader is in the same list, and a page has 30 of them.
    expect(JSON.stringify(await told("changes_list", { most: 100 }))).toContain(
      "Published sample@1"
    )
  })
})

describe("a refusal", () => {
  it("names each field of a body that cannot trade, and adds nothing", async () => {
    await done("strategy_register", SAMPLE_STRATEGY)
    const { body } = version(0)
    const refusal = await refused(ADD, {
      ...version(0),
      body: { ...body, maxEntries: 0, cooldown: -1 },
    })
    expect(refusal).toMatchObject({ status: 400, reason: "bad_body" })
    expect(refusal.error).toMatch(/^body\.maxEntries: /m)
    expect(refusal.error).toMatch(/^body\.cooldown: /m)
    expect(
      (await refused(ADD, { ...version(0), body: { ...body, size: 1 } })).error
    ).toMatch(/^body\.size: /m)
    expect(
      (await refused(ADD, { ...version(0), body: versionWish(0).body })).error
    ).toMatch(/^body\.contractTypeId: /m)
    expect(await told(HISTORY, { id: "sample" })).toMatchObject({
      versions: [],
    })
  })

  it("says what is there instead and what to call", async () => {
    await done("experiment_register", SAMPLE)
    await done("strategy_register", SAMPLE_STRATEGY)
    await done(ADD, version(0))
    await done("strategy_register", { ...SAMPLE_STRATEGY, id: "other" })
    const cases: [string, object, string, RegExp][] = [
      [
        "strategy_register",
        { ...SAMPLE_STRATEGY, thesis: "Another bet." },
        "id_taken",
        /another thesis, .*strategy_version_add {"strategyId":"sample"}/,
      ],
      [
        "strategy_register",
        {
          ...{ ...SAMPLE_STRATEGY, payer: "Somebody" },
          originExperimentId: SAMPLE.id,
        },
        "id_taken",
        /another payer, originExperimentId, /,
      ],
      [
        ADD,
        version(0, { strategyId: "other" }),
        "same_body",
        /^body: sample@1 trades exactly this already/,
      ],
      [ADD, version(0, { strategyId: "no" }), "no_strategy", /history_read {}/],
      [ADD, version(9, { parentVersionId: "no@1" }), "no_version", /"no@1"/],
      [ADD, version(9, { experimentId: "no" }), "no_experiment", /"no"/],
      [PUBLISH, { versionId: "sample@9" }, "no_version", /{"id":"sample"}/],
      [
        RETIRE,
        { id: "sample@1", why: "It lost." },
        "not_published",
        /"id":"sample"/,
      ],
    ]
    for (const [name, input, reason, words] of cases) {
      const refusal = await refused(name, input)
      expect(refusal, name).toMatchObject({ reason })
      expect(refusal.error).toMatch(words)
    }
    // The version whose experiment is not there was not added either.
    expect(await told(HISTORY, { id: "sample" })).toMatchObject({
      versions: [{ id: "sample@1" }],
    })
  })
})

it("changes no bot when a version is published, withdrawn or retired", async () => {
  await done("strategy_register", SAMPLE_STRATEGY)
  await done(ADD, version(0))
  const bots = async () =>
    JSON.stringify([
      await told("bots_list", {}),
      await told("bot_status", { bot: "real" }),
      await told("bot_status", { bot: "paper" }),
    ])
  const before = await bots()

  const written: string[] = []
  const { store } = bench.tools
  const write = store.write.bind(store)
  const swap = store.compareAndSwap.bind(store)
  store.write = (name, ...rest) => {
    written.push(name)
    return write(name, ...rest)
  }
  store.compareAndSwap = (name, ...rest) => {
    written.push(name)
    return swap(name, ...rest)
  }
  await done(PUBLISH, { versionId: "sample@1" })
  await done(RETIRE, { id: "sample@1", why: "It lost." })
  await done(RETIRE, { id: "sample", why: "It lost." })
  expect(written.length).toBeGreaterThan(0)
  // The log of changes and the record of the account, and no document that a bot reads.
  expect(
    written.filter(
      (name) => !/^(agent\/owner\/|bot\/owner\/account-record\/)/.test(name)
    )
  ).toEqual([])
  expect(await bots()).toBe(before)
})
