import { expect, it } from "vitest"

import { ASKED, openBench, settled } from "./testing/tools"

const PULLS = "/repos/macanderson/ktrader/pulls"

/** A pull request as GitHub shows it, with one check on its last commit. */
function pullOnGitHub(
  bench: ReturnType<typeof openBench>,
  {
    check = "success",
    merged = false,
    sha = "aaaaaaaaaa",
  }: { check?: string | null; merged?: boolean; sha?: string } = {}
) {
  const { answers } = bench.github
  answers.clear()
  answers.set(`${PULLS}?`, [{ number: 5 }])
  answers.set(`${PULLS}/5`, {
    number: 5,
    html_url: "https://github.com/macanderson/ktrader/pull/5",
    state: merged ? "closed" : "open",
    merged_at: merged ? new Date(bench.clock.ts).toISOString() : null,
    merge_commit_sha: merged ? sha : null,
    mergeable_state: "clean",
    head: { sha },
    base: { ref: "main" },
  })
  answers.set(`/repos/macanderson/ktrader/commits/${sha}/check-runs`, {
    check_runs: [
      {
        name: "test",
        status: check === null ? "in_progress" : "completed",
        conclusion: check,
        html_url: "https://github.com/run/1",
      },
    ],
  })
}

it("works on several sessions at once, each in its own checkout and branch, and the rest wait their turn", async () => {
  const { sessions, turns, stateOf } = openBench({ atOnce: 2 })
  const ids = ["One", "Two", "Three"].map(
    (title) => sessions.start({ ...ASKED, title }, null).id
  )
  await settled()
  expect(ids.map(stateOf)).toEqual(["working", "working", "queued"])
  expect(turns.map(({ asked }) => asked.cwd)).toEqual([
    "/trees/id01",
    "/trees/id02",
  ])
  expect(
    sessions
      .list()
      .sessions.map(({ branch }) => branch)
      .sort()
  ).toEqual(["stella/one-id01", "stella/three-id03", "stella/two-id02"])
  await turns[0]?.end()
  expect(ids.map(stateOf)).toEqual(["done", "working", "working"])
})

it("tells a new session how to work, and later only what is new", async () => {
  const { sessions, turns } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  const first = turns[0]
  expect(first?.asked.resume).toBeNull()
  expect(first?.asked.overlay).toBe("/etc/medium.toml")
  expect(first?.asked.prompt).toMatch(
    /branch stella\/fix-the-clock-id01[^]*The task:\nFix the clock\.$/
  )
  first?.read()
  first?.heard.onEntry({ kind: "said", text: "Done." })
  first?.heard.onCost(0.25)
  await first?.end()
  await sessions.send(id, "And the date.")
  await settled()
  expect(turns[1]?.asked.resume).toBe("ses-1")
  expect(turns[1]?.asked.prompt).toBe("And the date.")
  const { session, entries, next } = sessions.read(id, 0)
  expect(entries).toEqual([
    { kind: "asked", text: "Fix the clock." },
    { kind: "said", text: "Done." },
    { kind: "asked", text: "And the date." },
  ])
  expect(session).toMatchObject({ turns: 2, costUsd: 0.25 })
  expect(sessions.read(id, next).entries).toEqual([])
})

it("sends a message into the running turn, and starts another turn when it came too late", async () => {
  const { sessions, turns, commands, stateOf } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  turns[0]?.read()
  await sessions.send(id, "Use UTC.")
  await sessions.send(id, "And a test.")
  expect(commands).toEqual([
    ["stella", "whistle", "--session", "ses-1", "--", "Use UTC."],
    ["stella", "whistle", "--session", "ses-1", "--", "And a test."],
  ])
  turns[0]?.heard.onSteered()
  await turns[0]?.end()
  expect(stateOf(id)).toBe("working")
  expect(turns[1]?.asked.prompt).toBe("And a test.")
  turns[1]?.read()
  await turns[1]?.end()
  expect(stateOf(id)).toBe("done")
})

it("stops a session, and lets it go on with the next message", async () => {
  const { sessions, turns, stateOf } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  turns[0]?.read()
  expect(sessions.stop(id).state).toBe("stopped")
  await settled()
  expect(turns[0]?.isStopped).toBe(true)
  expect(stateOf(id)).toBe("stopped")
  await sessions.send(id, "Go on.")
  await settled()
  expect(turns[1]?.asked).toMatchObject({ resume: "ses-1", prompt: "Go on." })
})

it("says why a session failed, and tries again with the next message", async () => {
  const { sessions, turns, stateOf } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  await turns[0]?.end({ ok: false, problem: "The model has no credit." })
  expect(sessions.read(id, 0).session).toMatchObject({
    state: "failed",
    problem: "The model has no credit.",
  })
  await sessions.send(id, "Again.")
  await settled()
  expect(stateOf(id)).toBe("working")
  // The model never read the task, so it comes along once more.
  expect(turns[1]?.asked.prompt).toMatch(/Fix the clock\.\n\nAgain\.$/)
})

it("goes on after the machine or the server stopped in the middle", async () => {
  const before = openBench()
  const read = before.sessions.start(ASKED, null).id
  before.sessions.start({ ...ASKED, title: "Unread" }, null)
  await settled()
  before.turns[0]?.read()

  const after = openBench({ dir: before.dir })
  after.sessions.goOn()
  await settled()
  expect(after.turns.map(({ asked }) => [asked.resume, asked.prompt])).toEqual([
    ["ses-1", null],
    [null, expect.stringMatching(/Fix the clock\.$/)],
  ])
  expect(after.sessions.read(read, 0).entries).toHaveLength(1)
})

it("wakes a session once when its CI has failed, and once when it is green", async () => {
  const bench = openBench()
  const { sessions, turns, stateOf } = bench
  const { id } = sessions.start(ASKED, null)
  await settled()
  pullOnGitHub(bench, { check: null })
  await turns[0]?.end()
  await sessions.watch()
  expect(stateOf(id)).toBe("done")
  expect(sessions.read(id, 0).session.pull).toMatchObject({
    number: 5,
    state: "open",
    checks: "running",
  })

  pullOnGitHub(bench, { check: "failure" })
  await sessions.watch()
  // Seen once: more checks may still come.
  expect(turns).toHaveLength(1)
  await sessions.watch()
  await settled()
  expect(turns[1]?.asked.prompt).toMatch(
    /CI failed on Pull request #5[^]*test: https:\/\/github\.com\/run\/1/
  )
  turns[1]?.read()
  await turns[1]?.end()
  await sessions.watch()
  await sessions.watch()
  expect(turns).toHaveLength(2)

  pullOnGitHub(bench, { sha: "bbbbbbbbbb" })
  await sessions.watch()
  await sessions.watch()
  await settled()
  expect(turns[2]?.asked.prompt).toMatch(/CI is green on Pull request #5/)
})

it("watches the deploy of the merge, and wakes the session when it failed", async () => {
  const bench = openBench()
  const { sessions, turns, github } = bench
  sessions.start(ASKED, null)
  await settled()
  pullOnGitHub(bench, { merged: true })
  github.answers.set("/repos/macanderson/ktrader/deployments?", [
    { id: 8, environment: "Production" },
  ])
  const deploy = (state: string) =>
    github.answers.set("/repos/macanderson/ktrader/deployments/8/statuses", [
      { state, target_url: "https://deploy/8" },
    ])
  deploy("in_progress")
  await turns[0]?.end()
  await sessions.watch()
  await sessions.watch()
  expect(turns).toHaveLength(1)
  deploy("failure")
  await sessions.watch()
  await sessions.watch()
  await settled()
  expect(turns[1]?.asked.prompt).toMatch(
    /is merged, and this failed[^]*the deploy to Production: https:\/\/deploy\/8/
  )
})

it("stops looking when the merge is live", async () => {
  const bench = openBench()
  const { sessions, turns, clock, github } = bench
  sessions.start(ASKED, null)
  await settled()
  pullOnGitHub(bench, { merged: true })
  await turns[0]?.end()
  clock.ts += 14 * 60_000
  await sessions.watch()
  await sessions.watch()
  github.asked.length = 0
  await sessions.watch()
  // CI and the deploy of a merge need a while to start.
  expect(github.asked).not.toEqual([])
  clock.ts += 2 * 60_000
  await sessions.watch()
  github.asked.length = 0
  await sessions.watch()
  expect(github.asked).toEqual([])
  expect(turns).toHaveLength(1)
})

it("tells the session that started another what came of it", async () => {
  const bench = openBench()
  const { sessions, turns } = bench
  const parent = sessions.start(ASKED, null).id
  const child = sessions.start({ ...ASKED, title: "A part" }, parent)
  expect(child.parent).toBe(parent)
  await settled()
  turns[0]?.read()
  await turns[0]?.end()
  turns[1]?.heard.onEntry({ kind: "said", text: "The part is built." })
  await turns[1]?.end()
  expect(turns[2]?.asked.resume).toBe("ses-1")
  expect(turns[2]?.asked.prompt).toMatch(
    /The session id02 that you started \("A part"\) is done\.[^]*The part is built\.$/
  )
})

it("starts nothing without its keys, and begins once they are there", async () => {
  const { sessions, turns, keys, github, stateOf } = openBench()
  const waiting = sessions.start(ASKED, null).id
  await settled()
  await turns[0]?.end()
  const { models } = keys.now
  keys.now = { ...keys.now, models: {} }
  github.isSignedIn = false
  expect(sessions.list().lacks).toHaveLength(2)
  expect(() => sessions.start(ASKED, null)).toThrow(/ANTHROPIC_API_KEY/)
  await sessions.send(waiting, "More.")
  expect(stateOf(waiting)).toBe("queued")
  keys.now = { ...keys.now, models }
  github.isSignedIn = true
  await sessions.watch()
  expect(stateOf(waiting)).toBe("working")
})

it("deletes a checkout that nobody used for three days, never one at work", async () => {
  const { sessions, turns, clock, removed } = openBench()
  sessions.start(ASKED, null)
  sessions.start(ASKED, null)
  await settled()
  await turns[0]?.end()
  await sessions.tidy()
  expect(removed).toEqual([])
  clock.ts += 4 * 24 * 60 * 60_000
  await sessions.tidy()
  expect(removed).toEqual(["id01"])
})
