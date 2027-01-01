/** The two ways to set an experiment going: a run of its study, and a coding session that writes one. */
import type { CodingAsked, CodingServer } from "@ktrader/agent/sessions"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { DECIDES, labBench, SAMPLE, UNSEEN } from "../testing/lab"
import { OWNER } from "../testing/tools"

import { readApprovals } from "./store"
import { STUDY_PAGE, studyStarter } from "./study-runs"

const bench = labBench()
const { done, told, refused } = bench
const ID = SAMPLE.id
const START = "experiment_run_start"
const RUN = { id: ID, program: "notes/sample/run.py" }
const TOKEN = "a-made-up-token-for-github"
const PAGE = "https://github.com/macanderson/ktrader-data/actions/runs/1"

const github = vi.fn<typeof fetch>()
/** What GitHub answers from now on. */
const answers = (status: number, body: object | null) =>
  github.mockImplementation(() =>
    Promise.resolve(
      new Response(body === null ? null : JSON.stringify(body), { status })
    )
  )
beforeEach(async () => {
  github.mockReset()
  answers(200, { workflow_run_id: 1, html_url: PAGE })
  bench.tools.startStudy = studyStarter({ LAB_GITHUB_TOKEN: TOKEN }, github)
  await done("experiment_register", { ...SAMPLE, decides: DECIDES })
})

describe("experiment_run_start", () => {
  it("starts the workflow of main, sets the experiment to running and answers with the run", async () => {
    const answer = await told(START, { ...RUN, commit: "a".repeat(40) })
    expect(answer.done).toBe(`Started the study: ${PAGE}`)
    expect(answer.next).toContain(`experiment_reading_add {"id":"${ID}"}`)
    const [address, sent] = github.mock.calls[0] ?? []
    expect(address).toBe(
      "https://api.github.com/repos/macanderson/ktrader-data/actions/workflows/study.yml/dispatches"
    )
    expect(JSON.parse(sent?.body as string)).toEqual({
      ref: "main",
      inputs: { program: RUN.program, commit: "a".repeat(40) },
    })
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      ...{ status: "running", links: { runs: [PAGE] } },
    })
  })

  it("starts nothing when the same call comes again, and answers with the run that is there", async () => {
    await done(START, RUN)
    for (let time = 0; time < 2; time++)
      expect((await told(START, RUN)).done).toBe(
        `The same call came a few minutes ago, so nothing new was started. Started the study: ${PAGE}`
      )
    expect(github).toHaveBeenCalledTimes(1)
    // Another program and a later call are runs of their own.
    await done(START, { ...RUN, program: "notes/sample/other.py" })
    bench.tools.clock.now += 11 * 60_000
    await done(START, RUN)
    expect(github).toHaveBeenCalledTimes(3)
  })

  it("says what is missing without a token, and how to start it all the same", async () => {
    for (const env of [{}, { LAB_GITHUB_TOKEN: " " }]) {
      bench.tools.startStudy = studyStarter(env, github)
      const refusal = await refused(START, RUN)
      expect(refusal).toMatchObject({ status: 503, reason: "no_lab_token" })
      expect(refusal.error).toMatch(/^LAB_GITHUB_TOKEN is not set/)
      expect(refusal.error).toContain(
        "gh workflow run study.yml -R macanderson/ktrader-data --ref main -f program=notes/sample/run.py"
      )
    }
    expect(github).not.toHaveBeenCalled()
    expect(await readApprovals(bench.tools.store, OWNER)).toHaveLength(1)
  })

  it("never shows the token, whatever GitHub does", async () => {
    const seen: string[] = []
    const logged = vi
      .spyOn(console, "error")
      .mockImplementation((...words) => void seen.push(JSON.stringify(words)))
    const cases: [() => void, RegExp][] = [
      [() => answers(401, { message: TOKEN }), /refused LAB_GITHUB_TOKEN/],
      [() => answers(422, { message: `No: ${TOKEN}` }), /422: No: \[hidden\]/],
      [() => github.mockRejectedValue(new Error(TOKEN)), /did not answer/],
    ]
    for (const [prepare, words] of cases) {
      prepare()
      const { error } = await refused(START, RUN)
      expect(error).toMatch(words)
      seen.push(error)
    }
    seen.push(
      JSON.stringify(await readApprovals(bench.tools.store, OWNER)),
      JSON.stringify(await told("experiment_read", { id: ID }))
    )
    logged.mockRestore()
    expect(seen.join()).not.toContain(TOKEN)
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      status: "planned",
    })
  })

  it("names the page of the workflow when GitHub does not name the run", async () => {
    answers(204, null)
    expect((await told(START, RUN)).done).toContain(STUDY_PAGE)
  })

  it.each(["run.py", "notes/../run.py", "notes/a b.py", "notes//run.py"])(
    "refuses the program %s",
    async (program) => {
      expect(await refused(START, { ...RUN, program })).toMatchObject({
        reason: "bad_input",
        error: expect.stringContaining("under notes/ or ktrader/") as unknown,
      })
    }
  )
})

describe("coding_start with an experiment", () => {
  const start = vi.fn((asked: CodingAsked) =>
    Promise.resolve({ ...asked, id: "abcd1234", branch: "stella/sample" })
  )
  beforeEach(() => {
    start.mockClear()
    bench.tools.coding = { start } as unknown as CodingServer
  })

  it("gives the session the plan, and links the two", async () => {
    await done("coding_start", { experiment: ID, task: "Begin with November." })
    const asked = start.mock.calls[0]?.[0]
    expect(asked).toMatchObject({
      title: `Experiment ${ID}`,
      repository: "macanderson/ktrader-data",
    })
    for (const words of [
      SAMPLE.hypothesis,
      `Experiment: \`${ID}\``,
      '"bar": 1',
      "Begin with November.",
      "experiment_reading_add",
    ])
      expect(asked?.prompt).toContain(words)
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      ...{ status: "running", links: { runs: ["coding session abcd1234"] } },
    })
    // The same call again starts no second session on the same work.
    await done("coding_start", { experiment: ID, task: "Begin with November." })
    expect(start).toHaveBeenCalledTimes(1)
  })

  it("tells the session nothing that is kept from agents", async () => {
    await done("experiment_register", {
      ...{ ...UNSEEN, id: "unseen", seen: [ID] },
      ...{ killIf: "Secret words", decides: DECIDES },
    })
    await done("experiment_steps_set", {
      ...{ id: "unseen", steps: [{ text: "Secret step" }] },
    })
    await done("coding_start", { experiment: "unseen" })
    const prompt = start.mock.calls[0]?.[0].prompt
    expect(prompt).toContain(UNSEEN.hypothesis)
    expect(prompt).not.toMatch(/Secret|"bar"/)
  })

  it("needs a title and a task, or an experiment that is there", async () => {
    expect(await refused("coding_start", { title: "Fix it" })).toMatchObject({
      reason: "bad_input",
      error: expect.stringContaining("or the experiment") as unknown,
    })
    expect(await refused("coding_start", { experiment: "no" })).toMatchObject({
      reason: "no_experiment",
    })
    expect(start).not.toHaveBeenCalled()
  })
})
