/**
 * What the commands of the Lab tell an agent of an experiment on weeks that no agent may see.
 * Each call is made twice over: once where the stored judge reading passed and once where it
 * failed. The answers have to be the same, letter by letter, or they tell which it was.
 */
import { EXPERIMENT_STRATEGY_ROLES } from "@ktrader/core/strategy/record"
import { addReading, linkExperimentStrategy } from "@ktrader/db"
import { startOver } from "@ktrader/db/testing/database"
import { readingWish, versionWish } from "@ktrader/db/testing/samples"
import { describe, expect, it } from "vitest"

import { DECIDES, JUDGE, labBench, SAMPLE, UNSEEN } from "../testing/lab"
import { NOW, OWNER } from "../testing/tools"

import { readingChanges } from "./experiment-readings"
import { experimentWith } from "./experiments-read"

const bench = labBench()
const { done, told, refused } = bench
const ID = SAMPLE.id
const ADD = "experiment_reading_add"
const RECORD = "experiment_record_result"

/** A judge reading that somebody else stored, with numbers that nobody may learn. */
const judged = async (passed: boolean) => {
  const wish = readingWish({
    ...{ passed, value: passed ? 77.25 : -77.25, runUrl: JUDGE.runUrl },
    ...{ dataFrom: "2026-12-06", dataTo: null, note: "Secret words" },
  })
  expect(await addReading(bench.test.db, OWNER, wish, NOW)).toMatchObject({
    added: true,
  })
}
const SECRET = /77\.25|Secret words/

/** Every call against a store where the judge passed, and the same against one where it failed. */
async function bothWays(
  prepare: (passed: boolean) => Promise<void>,
  ask: () => Promise<unknown>
) {
  const answers: string[] = []
  for (const passed of [true, false]) {
    if (answers.length > 0) await startAgain()
    await prepare(passed)
    // The database's own clock says when a reading was added.
    answers.push(JSON.stringify(await ask()).replaceAll(/"added":"[^"]+"/g, ""))
  }
  expect(answers[0]).toBe(answers[1])
  expect(answers[0]).not.toMatch(SECRET)
  return answers[0] ?? ""
}
const startAgain = () => startOver(bench.test)
const answerOf = async (name: string, input: object): Promise<unknown> => {
  try {
    return await refused(name, input)
  } catch {
    return told(name, input)
  }
}

const GUESSES = [
  { value: 77.25, passed: true },
  { value: -77.25, passed: false },
  { value: 1, passed: null },
]

describe("experiment_reading_add", () => {
  it("gives one answer to a guess, a repeat and a second judge, whatever the stored one says", async () => {
    await bothWays(
      async (passed) => {
        await done("experiment_register", { ...UNSEEN, decides: DECIDES })
        await judged(passed)
      },
      async () => {
        const answers = []
        for (const runUrl of [JUDGE.runUrl, "https://example.com/run/2"])
          for (const guess of GUESSES)
            answers.push(await refused(ADD, { ...JUDGE, runUrl, ...guess }))
        // All six alike too: not even which call was the repeat.
        expect(new Set(answers.map((one) => JSON.stringify(one))).size).toBe(1)
        expect(answers[0]).toMatchObject({ reason: "reading_not_added" })
        return answers
      }
    )
  })

  it("names the metric and the unit to a judge of another number, whatever is stored and sent", async () => {
    const decides = { ...DECIDES, bar: 77.25, baseline: "Secret words" }
    const wrong = [{ metric: "hit rate" }, { unit: "percent" }]
    await bothWays(
      async (passed) => {
        await done("experiment_register", { ...UNSEEN, decides })
        expect(await told("experiment_read", { id: ID })).toMatchObject({
          decides: { metric: "net per contract", unit: "cents" },
        })
        const before = await refused(ADD, { ...JUDGE, ...wrong[0] })
        await judged(passed)
        expect(await refused(ADD, { ...JUDGE, ...wrong[0] })).toEqual(before)
      },
      async () => {
        const answers = []
        for (const change of wrong) {
          const said = new Set<string>()
          for (const guess of GUESSES) {
            const sent = { ...JUDGE, ...change, ...guess }
            said.add(JSON.stringify(await refused(ADD, sent)))
          }
          expect(said.size).toBe(1)
          answers.push(...said)
        }
        expect(answers[0]).toContain("other_metric")
        expect(answers[0]).toContain("net per contract")
        return [...answers, await told("experiment_read", { id: ID })]
      }
    )
  })

  it("gives one answer to the numbers of another kind that are there or not", async () => {
    await done("experiment_register", UNSEEN)
    const learn = { ...JUDGE, kind: "learn", value: 77.25 }
    await done(ADD, learn)
    const same = await refused(ADD, learn)
    expect(await refused(ADD, { ...learn, value: 3 })).toEqual(same)
    expect(same.error).not.toMatch(SECRET)
  })

  it("takes no judge for one that is done, and the answer does not tell its verdict", async () => {
    for (const verdict of ["passes", "fails"]) {
      await startAgain()
      await done("experiment_register", UNSEEN)
      await done(RECORD, { id: ID, status: "done", verdict, result: "Said." })
      const answers = []
      for (const guess of GUESSES)
        answers.push(await refused(ADD, { ...JUDGE, ...guess }))
      expect(new Set(answers.map((one) => JSON.stringify(one))).size).toBe(1)
      expect(answers[0]).toMatchObject({ reason: "done_already" })
      expect(JSON.stringify(answers[0])).not.toMatch(/passes|fails/)
    }
  })

  it("gives the same answers from the change itself when the judge came in after the plan", async () => {
    const { run } = readingChanges.experiment_reading_add
    await bothWays(
      async (passed) => {
        await done("experiment_register", UNSEEN)
        await judged(passed)
      },
      () =>
        Promise.all(
          GUESSES.map((guess) =>
            run(
              {
                id: ID,
                kind: "judge",
                metric: JUDGE.metric,
                unit: "cents",
                runUrl: "run-3",
                provenance: "seen",
                ...guess,
              },
              bench.asker
            )
          )
        )
    )
  })

  it("adds the first one and does not say whether it passed or what the bar is", async () => {
    await done("experiment_register", { ...UNSEEN, decides: DECIDES })
    const first = await told(ADD, { ...JUDGE, passed: false })
    expect(first.done).toBe(
      `Added reading 1 to "${ID}". Its days are kept from agents, so an agent cannot write down how it ends. The owner can.`
    )
  })

  it("keeps a live reading on those weeks back though its experiment is open", async () => {
    await done("experiment_register", {
      ...SAMPLE,
      data: { ...UNSEEN.data, from: "2026-11-01", to: "2026-11-30" },
    })
    const live = { ...JUDGE, kind: "live", value: 77.25 }
    await done(ADD, live)
    const same = await refused(ADD, live)
    expect(await refused(ADD, { ...live, value: 2 })).toEqual(same)
    expect(same).toMatchObject({ reason: "reading_not_added" })
  })
})

describe("the other commands", () => {
  it("tell the same of an experiment whose judge passed and of one whose judge failed", async () => {
    const { db } = bench.test
    await bothWays(
      async (passed) => {
        await done("experiment_register", { ...UNSEEN, killIf: "Secret words" })
        await done("experiment_steps_set", {
          ...{ id: ID, done: [1] },
          steps: [{ text: "Secret words" }, { text: "More" }],
        })
        await done("strategy_register", {
          ...{ id: "sample", name: "A sample", thesis: "It pays." },
          ...{ contractTypeId: "test-15m", originExperimentId: ID },
        })
        await done("strategy_version_add", {
          ...{ strategyId: "sample", name: "The first" },
          body: versionWish(0).body,
        })
        await linkExperimentStrategy(db, OWNER, {
          ...{ experimentId: ID, versionId: "sample@1" },
          role: passed ? "produced" : "argues_against",
        })
        await judged(passed)
      },
      async () => [
        await told("experiment_read", { id: ID }),
        await told("strategy_history_read", { id: "sample" }),
        await told("strategy_history_read", {}),
        // The plan is fixed, also for somebody who sends what it says already.
        await refused("experiment_plan_revise", {
          ...{ id: ID, killIf: "Secret guess" },
        }),
        await refused("experiment_steps_set", { id: ID, steps: [] }),
        await refused(RECORD, { id: ID, status: "done" }),
        await refused(RECORD, {
          ...{ id: ID, strategies: [{ versionId: "no@1", role: "tests" }] },
        }),
        await refused("experiment_register", { ...SAMPLE, id: "another" }),
        await answerOf("experiment_register", UNSEEN),
      ]
    )
    const same = { id: ID, killIf: "Secret words" }
    const guess = { id: ID, killIf: "Secret guess" }
    expect(await refused("experiment_plan_revise", same)).toEqual(
      await refused("experiment_plan_revise", guess)
    )
    // The owner sees all of it.
    const person = {
      ...{ viewer: OWNER, tools: bench.tools },
      caller: "person" as const,
    }
    expect(JSON.stringify(await experimentWith(ID, person))).toMatch(SECRET)
  })

  it("can link a version, and the answer says nothing of how the experiment stands", async () => {
    await done("experiment_register", UNSEEN)
    await done("strategy_register", {
      ...{ id: "sample", name: "A sample", thesis: "It pays." },
      contractTypeId: "test-15m",
    })
    await done("strategy_version_add", {
      ...{ strategyId: "sample", name: "The first", body: versionWish(0).body },
      experimentId: ID,
    })
    await judged(true)
    const answer = await told(RECORD, {
      ...{ id: ID, strategies: [{ versionId: "sample@1", role: "tests" }] },
    })
    expect(answer.done).toBe(
      `Added what was sent to the experiment "${ID}". How it stands was not touched.`
    )
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      strategies: [{ versionId: "sample@1", role: null }],
    })
  })

  it("tell nothing of the links that are there, whichever role is stored and whichever is sent", async () => {
    const body = versionWish(0).body
    /** Adds a link to a store that has one already, and reads all that an agent can read of it. */
    const after = async (
      stored: (typeof EXPERIMENT_STRATEGY_ROLES)[number],
      add: () => Promise<unknown>
    ) => {
      await startAgain()
      await done("experiment_register", UNSEEN)
      await done("strategy_register", {
        ...{ id: "sample", name: "A sample", thesis: "It pays." },
        contractTypeId: "test-15m",
      })
      await done("strategy_version_add", {
        ...{ strategyId: "sample", name: "The first", body },
      })
      await linkExperimentStrategy(bench.test.db, OWNER, {
        ...{ experimentId: ID, versionId: "sample@1", role: stored },
      })
      const answers = [
        await add(),
        await told("experiment_read", { id: ID }),
        await told("strategy_history_read", { id: "sample" }),
        await told("strategy_history_read", { id: "sample@1" }),
      ]
      return JSON.stringify(answers)
    }
    const roles = EXPERIMENT_STRATEGY_ROLES
    const ways: (() => Promise<unknown>)[][] = [
      roles.map(
        (role) => () =>
          told(RECORD, {
            ...{ id: ID, strategies: [{ versionId: "sample@1", role }] },
          })
      ),
      [
        () =>
          told("strategy_version_add", {
            ...{ strategyId: "sample", name: "The first", body },
            experimentId: ID,
          }),
      ],
    ]
    for (const way of ways) {
      const answers = new Set<string>()
      for (const stored of roles)
        for (const add of way) answers.add(await after(stored, add))
      expect([...answers]).toHaveLength(1)
    }
  })

  it("refuse every new list of steps once one is done, and say the same of a right guess", async () => {
    await done("experiment_register", UNSEEN)
    const steps = [{ text: "Secret words" }, { text: "More" }]
    await done("experiment_steps_set", { id: ID, steps })
    // None is done yet, so the list can be written again.
    await done("experiment_steps_set", { id: ID, steps, done: [1] })
    const answers = []
    for (const guess of [steps, [...steps, { text: "New" }], [{ text: "No" }]])
      answers.push(
        await refused("experiment_steps_set", { id: ID, steps: guess })
      )
    expect(new Set(answers.map((one) => JSON.stringify(one))).size).toBe(1)
    expect(answers[0]).toMatchObject({ reason: "drops_done" })
    expect(answers[0]?.error).not.toMatch(SECRET)
    // What is added says nothing of what is there.
    const added = await told("experiment_steps_set", {
      ...{ id: ID, add: [{ text: "New" }], done: [2] },
    })
    expect(added.done).toBe(
      `"${ID}" has 3 steps, 2 of them done. Step 3 is next.`
    )
    expect(JSON.stringify(added)).not.toMatch(SECRET)
  })

  it("say the same of a strategy whichever experiment is named as its origin", async () => {
    await done("experiment_register", UNSEEN)
    await done("experiment_register", {
      ...{ ...SAMPLE, id: "open", variation: { exit: "none" } },
      seen: [ID],
    })
    const strategy = {
      ...{ id: "sample", name: "A sample", thesis: "It pays." },
      contractTypeId: "test-15m",
    }
    await done("strategy_register", { ...strategy, originExperimentId: ID })
    const answers = []
    for (const originExperimentId of [ID, "open", null])
      answers.push(
        (await told("strategy_register", { ...strategy, originExperimentId }))
          .done
      )
    expect(new Set(answers).size).toBe(1)
  })
})
