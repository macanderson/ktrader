/** The two ways to set an experiment going: a run of its study, and a coding session that writes one. */
import { ask } from "@ktrader/capabilities/approval"
import type { CodingAsked, CodingServer } from "@ktrader/agent/sessions"
import { listReadings } from "@ktrader/db"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { DECIDES, labBench, SAMPLE, UNSEEN } from "../testing/lab"
import { NOW, OWNER } from "../testing/tools"

import { changeApprovals, readApprovals } from "./store"
import { STUDY_PAGE, studiesOf } from "./study-runs"

const bench = labBench()
const { done, told, refused } = bench
const ID = SAMPLE.id
const START = "experiment_run_start"
const RUN = { id: ID, program: "notes/sample/run.py" }
const TOKEN = "a-made-up-token-for-github"
const API = "https://api.github.com/repos/macanderson/ktrader-data"
const DISPATCH = `${API}/actions/workflows/study.yml/dispatches`
const PAGE = "https://github.com/macanderson/ktrader-data/actions/runs/1"
const MAIN = "b".repeat(40)
const PUSHED = "a".repeat(40)
const AGAIN =
  "The same call came a few minutes ago, so nothing new was started."
const STARTED = `Started the study at commit ${MAIN}: ${PAGE}`

const planFor = (...ids: string[]) =>
  `# A plan\n\n${ids.map((id) => `Experiment: \`${id}\`\n`).join("")}\n## Hypothesis\n\n${SAMPLE.hypothesis}\n`

/** The plans of the private repository, by their path. */
let plans: Record<string, string>
/** What GitHub answers to a start instead of starting. */
let instead: (() => Promise<Response>) | null

/**
 * GitHub, as its documentation has it: version 2026-03-10 answers a dispatch with 200 and the
 * run, and refuses `return_run_details`. The one before answers 204 and says nothing of the
 * run, unless that field asks for it.
 */
const github = vi.fn<typeof fetch>((input, init) => {
  const address = input as string
  const body = (text: string | null, status = 200) =>
    Promise.resolve(new Response(text, { status }))
  const asked = address.slice(API.length)
  const commit = /^\/commits\/(.+)$/.exec(asked)?.[1]
  if (commit === "main") return body(MAIN)
  if (commit !== undefined)
    return [MAIN, PUSHED].includes(commit)
      ? body(commit)
      : body('{"message":"No commit found for SHA"}', 422)
  const file = /^\/contents\/(.+)\?ref=[0-9a-f]{40}$/.exec(asked)?.[1]
  if (file !== undefined) {
    if (file.endsWith(".py"))
      return file.includes("gone") ? body("{}", 404) : body("print()")
    const plan = plans[file]
    return plan === undefined ? body("{}", 404) : body(plan)
  }
  if (address !== DISPATCH) throw new Error(`Nobody asks GitHub for ${address}`)
  if (instead) return instead()
  const sent = JSON.parse(init?.body as string) as object
  const isNew =
    new Headers(init?.headers).get("x-github-api-version") === "2026-03-10"
  const asksForRun = "return_run_details" in sent
  if (isNew && asksForRun) return body('{"message":"Invalid request."}', 422)
  return isNew || asksForRun
    ? body(JSON.stringify({ workflow_run_id: 1, html_url: PAGE }))
    : body(null, 204)
})
const starts = () =>
  github.mock.calls.filter(([address]) => address === DISPATCH)

beforeEach(async () => {
  github.mockClear()
  plans = { "notes/sample/PLAN.md": planFor(ID) }
  instead = null
  bench.tools.studies = studiesOf({ LAB_GITHUB_TOKEN: TOKEN }, github)
  await done("experiment_register", { ...SAMPLE, decides: DECIDES })
})

describe("experiment_run_start", () => {
  it("starts the workflow of main, sets the experiment to running and answers with the run", async () => {
    const answer = await told(START, { ...RUN, commit: PUSHED })
    expect(answer.done).toBe(`Started the study at commit ${PUSHED}: ${PAGE}`)
    expect(starts()).toHaveLength(1)
    const sent = starts()[0]?.[1]
    expect(new Headers(sent?.headers).get("x-github-api-version")).toBe(
      "2026-03-10"
    )
    expect(JSON.parse(sent?.body as string)).toEqual({
      ref: "main",
      inputs: { program: RUN.program, commit: PUSHED },
    })
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      ...{ status: "running", links: { runs: [PAGE] } },
    })
  })

  it("names the call that writes the run down as one of the lab, with the commit of main", async () => {
    const next = (await told(START, RUN)).next as string
    expect(next).toContain("experiment_reading_add {")
    const call = JSON.parse(next.slice(next.indexOf("{"))) as object
    expect(call).toEqual({
      ...{ id: ID, kind: "judge", program: RUN.program, commit: MAIN },
      ...{ runUrl: PAGE, provenance: "lab" },
    })
    const { metric, unit } = DECIDES
    await done("experiment_reading_add", { ...call, metric, unit, value: 2 })
    expect(await listReadings(bench.test.db, OWNER, ID)).toMatchObject([
      { provenance: "lab", program: RUN.program, commit: MAIN, passed: true },
    ])
  })

  it("starts nothing when the same call comes again, and says how to run it once more", async () => {
    await done(START, RUN)
    for (let time = 0; time < 2; time++) {
      const again = await told(START, RUN)
      expect(again.done).toBe(
        `${AGAIN} ${STARTED} To run it once more on purpose, send it with "commit":"${MAIN}".`
      )
      expect(again.next).toContain(PAGE)
    }
    expect(starts()).toHaveLength(1)
    await done(START, { ...RUN, commit: MAIN })
    expect(starts()).toHaveLength(2)
    expect((await told(START, { ...RUN, commit: MAIN })).done).toContain(
      "send it again after 2026-12-28T19:32:30.000Z"
    )
    // Another program and a later call are runs of their own.
    await done(START, { ...RUN, program: "notes/sample/other.py" })
    bench.tools.clock.now += 11 * 60_000
    await done(START, RUN)
    expect(starts()).toHaveLength(4)
  })

  it("starts one run for two calls at the same moment", async () => {
    const both = await Promise.all([told(START, RUN), told(START, RUN)])
    expect(starts()).toHaveLength(1)
    const said = both.map((one) => one.done as string)
    expect(said).toContain(STARTED)
    expect(said.filter((one) => one.startsWith(AGAIN))).toHaveLength(1)
  })

  it("is not held up by a call that was written down and given up", async () => {
    await changeApprovals(bench.tools.store, OWNER, (saved) =>
      ask(saved, {
        ...{ id: "given-up", capability: START, input: RUN },
        ...{ summary: "Run it.", details: [], via: "mcp" },
        ...{ conversation: null, askedTs: NOW },
      })
    )
    bench.tools.clock.now += 61_000
    expect((await told(START, RUN)).done).toBe(STARTED)
  })

  it("says what is missing without a token, and how to start it all the same", async () => {
    for (const env of [{}, { LAB_GITHUB_TOKEN: " " }]) {
      bench.tools.studies = studiesOf(env, github)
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
    const says = (status: number, message: string) => () =>
      Promise.resolve(Response.json({ message }, { status }))
    const cases: [() => Promise<Response>, RegExp][] = [
      [says(401, TOKEN), /refused LAB_GITHUB_TOKEN/],
      [says(422, `No: ${TOKEN}`), /422: No: \[hidden\]/],
      [() => Promise.reject(new Error(TOKEN)), /did not answer/],
    ]
    for (const [answer, words] of cases) {
      instead = answer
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
    instead = () => Promise.resolve(new Response(null, { status: 204 }))
    expect((await told(START, RUN)).done).toContain(STUDY_PAGE)
  })

  it("starts nothing for a study of another experiment, or when nobody can tell whose it is", async () => {
    const cases: [Record<string, string>, string, RegExp][] = [
      [
        { "notes/sample/PLAN.md": planFor("another") },
        "other_experiment",
        /^program: notes\/sample\/PLAN\.md belongs to "another" .*{"id":"another","program":"notes\/sample\/run\.py"}/,
      ],
      [
        { "notes/sample/PLAN.md": planFor() },
        "other_experiment",
        /names no experiment\. Write the line Experiment: `sample-exit-65`/,
      ],
      [{}, "no_study_plan", /^program: there is no PLAN\.md/],
      [
        { "notes/sample/PLAN.md": `Experiment: \`${ID}\`` },
        "no_study_plan",
        /with a hypothesis/,
      ],
      [
        {
          "notes/sample/PLAN.md": `Experiment: \`${ID}\`\n\n## Hypothesis\n\nTBD\n`,
        },
        "no_study_plan",
        /with a hypothesis/,
      ],
      [
        {
          "notes/sample/PLAN.md": `Experiment: \`${ID}\`\n\n## Hypothesis\n\nIt pays.\n`,
        },
        "other_hypothesis",
        /of "sample-exit-65" word for word\. .*: Selling at 65 cents earns/,
      ],
      // The workflow asks it of each experiment that the plan names.
      [
        { "notes/sample/PLAN.md": planFor(ID, "another") },
        "not_registered",
        /names the experiment "another", which is not registered/,
      ],
    ]
    for (const [there, reason, words] of cases) {
      plans = there
      const refusal = await refused(START, RUN)
      expect(refusal).toMatchObject({ status: 409, reason })
      expect(refusal.error).toMatch(words)
    }
    // A plan above the folder of the study is not its plan.
    plans = { "notes/edge/PLAN.md": planFor(ID) }
    for (const program of ["notes/edge/sample/run.py", "notes/specs/a/run.py"])
      expect(await refused(START, { ...RUN, program })).toMatchObject({
        reason: "no_study_plan",
      })
    expect(
      await refused(START, { ...RUN, program: "notes/sample/gone.py" })
    ).toMatchObject({ status: 404, reason: "no_program" })
    const nowhere = { ...RUN, commit: "c".repeat(40) }
    expect((await refused(START, nowhere)).error).toMatch(/^commit: .*Push it/)
    expect(starts()).toEqual([])
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      status: "planned",
    })
  })

  it("finds the plan in a folder above, and takes one that names several experiments", async () => {
    await done("experiment_register", {
      ...{ ...SAMPLE, id: "another", variation: { exit: "none" } },
      seen: [ID],
    })
    plans = { "notes/sample/PLAN.md": planFor("another", ID) }
    await done(START, { ...RUN, program: "notes/sample/deep/run.py" })
    expect(starts()).toHaveLength(1)
  })

  it.each([
    [{ data: "data/sample ../secrets" }, /^data: Name folders/],
    [{ data: "elsewhere" }, /^data: Name folders/],
    [{ arguments: "--fast january" }, /^arguments: /],
  ])("refuses %j, as the workflow would", async (change, words) => {
    expect((await refused(START, { ...RUN, ...change })).error).toMatch(words)
  })

  it.each([
    "run.py",
    "ktrader/run.py",
    "notes/../run.py",
    "notes/a b.py",
    "notes//run.py",
  ])("refuses the program %s", async (program) => {
    expect(await refused(START, { ...RUN, program })).toMatchObject({
      reason: "bad_input",
      error: expect.stringContaining("under notes/") as unknown,
    })
  })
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
      'experiment_reading_add {"kind":"judge"',
      '"metric":"net per contract","unit":"cents"',
      '"provenance":"lab"',
    ])
      expect(asked?.prompt).toContain(words)
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      ...{ status: "running", links: { runs: ["coding session abcd1234"] } },
    })
    // The same call again starts no second session on the same work.
    const again = await told("coding_start", {
      ...{ experiment: ID, task: "Begin with November." },
    })
    expect(JSON.stringify(again)).toContain(
      "say in task what it does differently"
    )
    expect(start).toHaveBeenCalledTimes(1)
  })

  it("starts one session for two calls at the same moment", async () => {
    const call = { experiment: ID }
    await Promise.all([done("coding_start", call), done("coding_start", call)])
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
    expect(prompt).toContain('"metric":"net per contract","unit":"cents"')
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
