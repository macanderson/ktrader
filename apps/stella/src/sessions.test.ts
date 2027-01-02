import { expect, it } from "vitest"

import { ASKED, openBench, settled, TURN_LIMIT_MS } from "./testing/tools"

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
  first?.heard.onCost(0.25, true)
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
  turns[0]?.heard.onSteered("[whistle — from another session] Use UTC.")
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

it("finishes a turn that was cut off before it takes a message, and passes the message in", async () => {
  const { sessions, turns, commands, stateOf } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  turns[0]?.read()
  sessions.stop(id)
  await settled()
  await sessions.send(id, "Use UTC.")
  await settled()
  expect(turns[1]?.asked.prompt).toBe("Use UTC.")
  await turns[1]?.end({ ok: false, problem: "partway", isPartway: true })
  expect(turns[2]?.asked).toMatchObject({ resume: "ses-1", prompt: null })
  expect(commands).toEqual([])
  turns[2]?.read()
  await settled()
  expect(commands.map((words) => words.at(-1))).toEqual(["Use UTC."])
  turns[2]?.heard.onSteered("[whistle] Use UTC.")
  await turns[2]?.end()
  expect(stateOf(id)).toBe("done")
  expect(turns).toHaveLength(3)
})

it("gives every message once, also one that comes before Stella listens", async () => {
  const { sessions, turns, commands, stateOf } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  await sessions.send(id, "First.")
  expect(commands).toEqual([])
  turns[0]?.read()
  await sessions.send(id, "Second.")
  expect(commands.map((words) => words.at(-1))).toEqual(["First.", "Second."])
  turns[0]?.heard.onSteered("[whistle] Second.")
  await turns[0]?.end()
  // Stella took the first one, and the turn was over before the model could read it.
  expect(turns[1]?.asked.prompt).toBe("First.")
  await turns[1]?.end()
  expect(stateOf(id)).toBe("done")
})

it("keeps a message that comes between a stop and the end of the turn", async () => {
  const { sessions, turns } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  sessions.stop(id)
  await sessions.send(id, "Only the date.")
  // The first answer of the model was on its way.
  turns[0]?.read()
  await settled()
  expect(turns[1]?.asked).toMatchObject({
    resume: "ses-1",
    prompt: "Only the date.",
  })
})

it("knows its task when it was stopped before the model read it", async () => {
  const { sessions, turns } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  sessions.stop(id)
  await settled()
  await sessions.send(id, "Go on.")
  await settled()
  expect(turns[1]?.asked.prompt).toMatch(/Fix the clock\.\n\nGo on\.$/)
})

it("survives a full disk, and goes on when there is room again", async () => {
  const { sessions, turns, disk, problems, stateOf } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  disk.write = () => {
    throw new Error("ENOSPC")
  }
  turns[0]?.heard.onEntry({ kind: "said", text: "Working." })
  turns[0]?.read()
  await turns[0]?.end()
  expect(() => sessions.start(ASKED, null)).toThrow("ENOSPC")
  sessions.goOn()
  await settled()
  await sessions.watch()
  await settled()
  // It tries once each time, not for ever.
  expect(problems.length).toBeLessThan(20)
  expect(turns).toHaveLength(1)
  disk.write = () => undefined
  sessions.goOn()
  await settled()
  expect(stateOf(id)).toBe("working")
  expect(turns).toHaveLength(2)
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

it("gives the place and the checkout of a turn that timed out free, and lets a message go on with it", async () => {
  const { sessions, turns, stateOf, clock, removed } = openBench({ atOnce: 1 })
  const { id } = sessions.start(ASKED, null)
  const other = sessions.start({ ...ASKED, title: "Next" }, null).id
  await settled()
  expect(turns[0]?.asked.limitMs).toBe(TURN_LIMIT_MS)
  expect(stateOf(other)).toBe("queued")
  turns[0]?.read()
  await turns[0]?.end({ ok: false, problem: "The turn timed out." })
  expect(sessions.read(id, 0)).toMatchObject({
    session: { state: "failed", problem: "The turn timed out." },
    entries: [{ kind: "asked" }, { kind: "problem" }],
  })
  expect(stateOf(other)).toBe("working")
  clock.ts += 4 * 24 * 60 * 60_000
  await sessions.tidy()
  expect(removed).toEqual([id])
  await turns[1]?.end()
  await sessions.send(id, "Go on.")
  await settled()
  expect(turns[2]?.asked.resume).toBe("ses-1")
})

it("remembers that a part of the cost was never reported", async () => {
  const { sessions, turns } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  const cost = () => {
    const { costUsd, isCostReported } = sessions.read(id, 0).session
    return { costUsd, isCostReported }
  }
  turns[0]?.heard.onCost(0.25, true)
  expect(cost()).toEqual({ costUsd: 0.25, isCostReported: true })
  turns[0]?.heard.onCost(2, false)
  turns[0]?.heard.onCost(0.25, true)
  expect(cost()).toEqual({ costUsd: 2.5, isCostReported: false })
  // The dearest answer so far goes into the next turn: one of which nothing is known counts like it.
  await turns[0]?.end()
  await sessions.send(id, "Go on.")
  await settled()
  expect(turns.map(({ asked }) => asked.dearestUsd)).toEqual([0, 2])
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
  // The one that goes on has no prompt, and what it reads again still counts.
  const [goesOn, isNew] = after.turns.map(({ asked }) => asked.heardLetters)
  expect(goesOn).toBeGreaterThan(ASKED.prompt.length)
  expect(isNew).toBe(0)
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
  clock.ts += 50_000
  await sessions.watch()
  // CI and the deploy of a merge need a while to start.
  expect(github.asked).not.toEqual([])
  clock.ts += 60_000
  await sessions.watch()
  clock.ts += 60_000
  await sessions.watch()
  github.asked.length = 0
  clock.ts += 60_000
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

it("tells it also when the pull request has no checks, or GitHub was away at the end of the turn", async () => {
  for (const isAway of [false, true]) {
    const bench = openBench()
    const { sessions, turns, clock, github } = bench
    const parent = sessions.start(ASKED, null).id
    sessions.start({ ...ASKED, title: "A part" }, parent)
    await settled()
    await turns[0]?.end()
    pullOnGitHub(bench)
    // Only the part has a pull request.
    const found = github.answers.get(`${PULLS}?`)
    github.answers.delete(`${PULLS}?`)
    github.answers.set(
      `${PULLS}?state=all&per_page=1&head=macanderson%3Astella%2Fa-part`,
      found
    )
    github.answers.delete(
      "/repos/macanderson/ktrader/commits/aaaaaaaaaa/check-runs"
    )
    const minutes = async (count: number) => {
      for (let minute = 0; minute < count; minute++) {
        clock.ts += 60_000
        await sessions.watch()
      }
      await settled()
    }
    if (isAway)
      github.meanwhile = () => {
        throw new Error("502")
      }
    await turns[1]?.end()
    github.meanwhile = () => undefined
    await minutes(8)
    expect(turns[2]?.asked.prompt).toMatch(/^No check runs on Pull request #5/)
    if (isAway)
      github.meanwhile = () => {
        throw new Error("502")
      }
    await turns[2]?.end()
    github.meanwhile = () => undefined
    await minutes(8)
    expect(turns[3]?.asked.prompt).toMatch(
      /^The session id02 that you started \("A part"\) is done\./
    )
    await turns[3]?.end()
    await minutes(60)
    expect(turns).toHaveLength(4)
  }
})

it("looks less often at what rests for long", async () => {
  const bench = openBench()
  const { sessions, turns, clock, github } = bench
  sessions.start(ASKED, null)
  await settled()
  pullOnGitHub(bench, { check: null })
  await turns[0]?.end()
  const looksInAnHour = async (): Promise<number> => {
    github.asked.length = 0
    for (let minute = 0; minute < 60; minute++) {
      clock.ts += 60_000
      await sessions.watch()
    }
    return github.asked.filter((address) => address.includes("/pulls?")).length
  }
  expect(await looksInAnHour()).toBeGreaterThan(30)
  clock.ts += 24 * 60 * 60_000
  expect(await looksInAnHour()).toBeLessThanOrEqual(5)
})

it("does not watch again what somebody stopped while GitHub was asked", async () => {
  const bench = openBench()
  const { sessions, turns, github } = bench
  const { id } = sessions.start(ASKED, null)
  await settled()
  pullOnGitHub(bench, { check: null })
  await turns[0]?.end()
  github.meanwhile = () => sessions.stop(id)
  await sessions.watch()
  github.meanwhile = () => undefined
  pullOnGitHub(bench, { check: "failure" })
  await sessions.watch()
  await sessions.watch()
  await settled()
  expect(turns).toHaveLength(1)
})

it("ends an answer before it gets too long to read, and says where to go on", async () => {
  const { sessions, turns } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  const text = "x".repeat(12_000)
  for (let count = 0; count < 4; count++)
    turns[0]?.heard.onEntry({ kind: "said", text })
  const first = sessions.read(id, 0)
  expect([first.entries.length, first.next]).toEqual([3, 3])
  expect(sessions.read(id, first.next).entries).toHaveLength(2)
  // Whoever cuts off the end of an answer still has it.
  expect(Object.keys(first).indexOf("next")).toBeLessThan(
    Object.keys(first).indexOf("entries")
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

it("never deletes the checkout of a session that a message woke meanwhile", async () => {
  const { sessions, turns, clock, removed, removal, stateOf } = openBench()
  const ids = ["One", "Two"].map(
    (title) => sessions.start({ ...ASKED, title }, null).id
  )
  await settled()
  await turns[0]?.end()
  await turns[1]?.end()
  clock.ts += 4 * 24 * 60 * 60_000
  let isDeleted: () => void = () => undefined
  removal.until = new Promise((resolve) => {
    isDeleted = resolve
  })
  const tidied = sessions.tidy()
  for (const id of ids) await sessions.send(id, "More.")
  await settled()
  // The first waits until its old checkout is gone. The second keeps its own.
  expect(turns.slice(2).map(({ asked }) => asked.cwd)).toEqual(["/trees/id02"])
  isDeleted()
  await tidied
  await settled()
  expect(removed).toEqual(["id01"])
  expect(turns.slice(3).map(({ asked }) => asked.cwd)).toEqual(["/trees/id01"])
  expect(ids.map(stateOf)).toEqual(["working", "working"])
})

it("gives the last entries of a long log, and those before them", async () => {
  const { sessions, turns } = openBench()
  const { id } = sessions.start(ASKED, null)
  await settled()
  for (let n = 1; n <= 9; n++)
    turns[0]?.heard.onEntry({ kind: "said", text: `Word ${n}` })
  const last = sessions.read(id, 0, { last: 3 })
  expect(last.entries.map(({ text }) => text)).toEqual([
    "Word 7",
    "Word 8",
    "Word 9",
  ])
  expect(last).toMatchObject({ from: 7, next: 10 })
  const before = sessions.read(id, 0, { last: 50, before: 7 })
  expect(before.entries).toHaveLength(7)
  expect(before).toMatchObject({ from: 0, next: 7 })
  expect(before.entries[0]).toEqual({ kind: "asked", text: ASKED.prompt })
  // One entry can be longer than an answer may be.
  turns[0]?.heard.onEntry({ kind: "said", text: "a".repeat(19_000) })
  turns[0]?.heard.onEntry({ kind: "said", text: "b".repeat(19_000) })
  expect(sessions.read(id, 0, { last: 3 })).toMatchObject({ from: 11 })
})

it("keeps a question for the owner until somebody answers it", async () => {
  const bench = openBench()
  const { sessions, turns } = bench
  const { id } = sessions.start(ASKED, null)
  await settled()
  sessions.question(id, "Mint or blue?")
  expect(sessions.read(id, 0).session).toMatchObject({
    state: "working",
    question: "Mint or blue?",
  })
  await turns[0]?.end()
  expect(sessions.list().sessions[0]).toMatchObject({
    state: "done",
    question: "Mint or blue?",
  })
  // News of its pull request is no answer.
  pullOnGitHub(bench, { check: "failure" })
  await sessions.watch()
  bench.clock.ts += 60_000
  await sessions.watch()
  await settled()
  expect(sessions.read(id, 0).session.question).toBe("Mint or blue?")
  expect(await sessions.send(id, "Mint.")).toMatchObject({ question: null })
})

it("forgets a session with its checkout, and stops its turn first", async () => {
  const { sessions, turns, removed, dir, problems } = openBench({ atOnce: 1 })
  const { id } = sessions.start(ASKED, null)
  const next = sessions.start(ASKED, null)
  await settled()
  const removal = sessions.remove(id)
  await expect(sessions.send(id, "Wait.")).rejects.toThrow("being deleted")
  await removal
  expect(turns[0]?.isStopped).toBe(true)
  expect(removed).toEqual([id])
  expect(() => sessions.read(id, 0)).toThrow("There is no session")
  // Its place is free, and it does not come back with the next start of the server.
  await settled()
  expect(sessions.list().sessions).toMatchObject([
    { id: next.id, state: "working" },
  ])
  expect(
    openBench({ dir })
      .sessions.list()
      .sessions.map((one) => one.id)
  ).toEqual([next.id])
  expect(problems).toEqual([])
})
