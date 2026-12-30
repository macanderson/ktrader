/** scripts/progress/lanes.mjs and facts.mjs: which work is one lane, and who has it. */
import assert from "node:assert/strict"
import { describe, it } from "node:test"

const { checksOf } = await import("../../scripts/progress/facts.mjs")
const { lanesOf: all, list } = await import("../../scripts/progress/lanes.mjs")

const NOW = Date.parse("2026-12-30T12:00:00Z")
const minutes = (n) => new Date(NOW - n * 60_000).toISOString()
const save = (session, fields) => ({
  session,
  title: "a task",
  state: "working",
  activeAt: minutes(60),
  machine: "cloud",
  folders: [],
  rest: [],
  problems: [],
  ...fields,
})
const folder = (branch, bundle = "0.bundle") => ({
  repo: "ktrader",
  branch,
  bundle,
})
const pull = (number, branch, changed = 60) => ({
  number,
  branch,
  title: `pull ${number}`,
  base: "main",
  url: "u",
  checks: "all green",
  changedAt: NOW - changed * 60_000,
})
const facts = (fields) => ({
  repositories: [
    {
      repo: "ktrader",
      merged: [],
      branches: [],
      issues: [],
      pulls: [],
      ...fields.ktrader,
    },
  ],
  saves: [],
  claims: [],
  notes: [],
  copies: [],
  ...fields,
})
const lanesOf = (some, now) => all(some, now).lanes
const short = (lanes) => lanes.map((l) => [l.id, Boolean(l.busy)])

describe("the lanes", () => {
  it("are one per session, which has its pull requests and notes with it", () => {
    const lanes = lanesOf(
      facts({
        ktrader: { pulls: [pull(1, "claude/a"), pull(2, "claude/b")] },
        saves: [save("s1", { folders: [folder("claude/a")] })],
        notes: [
          {
            name: "n",
            status: "working",
            where: "claude/a",
            text: "",
            changedAt: NOW - 3600_000,
          },
          {
            name: "o",
            status: "done - all",
            where: "claude/a",
            text: "",
            changedAt: NOW,
          },
        ],
      }),
      NOW
    )
    assert.deepEqual(short(lanes), [
      ["s1", false],
      ["ktrader-2", false],
    ])
    assert.equal(lanes[0].pulls[0].number, 1)
    assert.deepEqual(
      lanes[0].notes.map((n) => n.name),
      ["n"]
    )
  })

  it("are busy for 20 minutes after a change, but free at once when the account has no usage left", () => {
    const at = (state, ago) =>
      lanesOf(
        facts({
          saves: [
            save("s1", {
              state,
              activeAt: minutes(ago),
              folders: [folder("x")],
            }),
          ],
        }),
        NOW
      )
    assert.deepEqual(short(at("working", 5)), [["s1", true]])
    assert.deepEqual(short(at("working", 21)), [["s1", false]])
    assert.deepEqual(short(at("limit", 1)), [["s1", false]])
  })

  it("leave out a session that ended its turn and has nothing unsaved, but not its pull request", () => {
    const lanes = lanesOf(
      facts({
        ktrader: { pulls: [pull(1, "claude/a")] },
        saves: [
          save("s1", { state: "waiting", folders: [folder("claude/a", null)] }),
        ],
      }),
      NOW
    )
    assert.deepEqual(short(lanes), [["ktrader-1", false]])
  })

  it("stay with the session that took them for as long as it works", () => {
    const at = (ago) =>
      lanesOf(
        facts({
          ktrader: { pulls: [pull(1, "claude/a")] },
          claims: [
            {
              lane: "ktrader-1",
              session: "s2",
              state: "taken",
              at: minutes(300),
              keys: [],
            },
          ],
          saves: [save("s2", { state: "waiting", activeAt: minutes(ago) })],
        }),
        NOW
      ).find((l) => l.id === "ktrader-1")
    assert.match(at(3).busy, /s2 took it/)
    assert.equal(at(30).busy, null)
  })

  it("end when they are given back as done, and open again when something changes", () => {
    const at = (changed) =>
      lanesOf(
        facts({
          ktrader: { pulls: [pull(1, "claude/a", changed)] },
          claims: [
            {
              lane: "ktrader-1",
              session: "s2",
              state: "done",
              at: minutes(60),
              keys: ["pull:ktrader:1"],
              text: "waits for the owner",
            },
          ],
        }),
        NOW
      ).length
    assert.equal(at(90), 0)
    assert.equal(at(30), 1)
  })

  it("keep the notes of a merged branch that name open work, and gather what is a day old", () => {
    const note = (name, where, hours) => ({
      name,
      status: "working",
      where,
      text: "",
      changedAt: NOW - hours * 3600_000,
    })
    const lanes = lanesOf(
      facts({
        ktrader: { merged: ["claude/a"] },
        notes: [note("n", "claude/a", 2), note("o", "", 30), note("p", "", 40)],
      }),
      NOW
    )
    assert.deepEqual(short(lanes), [
      ["after-ktrader-claude+a", false],
      ["leftovers", false],
    ])
    assert.equal(lanes[1].notes.length, 2)
  })

  it("are one lane for all sessions with the same branch, whoever took over from whom", () => {
    const taken = (lane, session, ago) => ({
      ...{ lane, session, state: "taken", at: minutes(ago), keys: [] },
    })
    // s1 ran out, s2 took it and ran out too. Nobody may get the branch twice.
    const both = [
      save("s1", { activeAt: minutes(300), folders: [folder("claude/a")] }),
      save("s2", {
        ...{ state: "limit", activeAt: minutes(2) },
        folders: [folder("claude/a")],
      }),
    ]
    const [one, ...others] = lanesOf(facts({ saves: both }), NOW)
    assert.deepEqual(short([one, ...others]), [["s2", false]])
    assert.deepEqual(
      one.saves.map((s) => s.session),
      ["s2", "s1"]
    )
    // Also when s2 has not made the branch yet.
    const early = facts({
      saves: [both[0], save("s2", { activeAt: minutes(1) })],
      claims: [taken("s1", "s2", 5)],
    })
    assert.deepEqual(short(lanesOf(early, NOW)), [["s2", true]])
    // s2 ended its turn long ago without a word: s1 is open again.
    const left = facts({
      saves: [both[0], save("s2", { state: "waiting", activeAt: minutes(30) })],
      claims: [taken("s1", "s2", 100)],
    })
    assert.deepEqual(short(lanesOf(left, NOW)), [["s1", false]])
  })

  it("are free at once when the session that took them has no usage left", () => {
    const at = (state) =>
      short(
        lanesOf(
          facts({
            ktrader: { pulls: [pull(1, "claude/a")] },
            claims: [
              {
                ...{ lane: "ktrader-1", session: "s2", state: "taken" },
                ...{ at: minutes(10), keys: [] },
              },
            ],
            saves: [save("s2", { state, activeAt: minutes(2) })],
          }),
          NOW
        )
      ).find(([id]) => id === "ktrader-1")
    assert.deepEqual(at("working"), ["ktrader-1", true])
    assert.deepEqual(at("limit"), ["ktrader-1", false])
  })

  it("keep a session for 20 minutes after its turn, and for longer when a folder could not be saved", () => {
    const at = (ago, problems) =>
      short(
        lanesOf(
          facts({
            ktrader: { pulls: [pull(1, "claude/a")] },
            saves: [
              save("s1", {
                ...{ state: "waiting", activeAt: minutes(ago), problems },
                folders: [folder("claude/a", null)],
              }),
            ],
          }),
          NOW
        )
      )
    assert.deepEqual(at(5, []), [["s1", true]])
    assert.deepEqual(at(25, []), [["ktrader-1", false]])
    assert.deepEqual(at(25, ["/x: too large"]), [["s1", false]])
  })

  it("give a folder that two sessions of one computer saved to the one that was active last", () => {
    const place = { ...folder("claude/a"), path: "/x" }
    const lanes = lanesOf(
      facts({
        saves: [
          save("s1", {
            ...{ machine: "mac", activeAt: minutes(90) },
            folders: [place, { ...folder("claude/b"), path: "/y" }],
          }),
          save("s2", {
            ...{ machine: "mac", activeAt: minutes(30) },
            folders: [{ ...place, bundle: null }],
            rest: [
              { kind: "stash", repo: "ktrader", clone: "/c", commit: "1" },
            ],
          }),
        ],
      }),
      NOW
    )
    assert.deepEqual(
      lanes.map((l) => [l.id, l.saves[0].folders.map((row) => row.path)]),
      [
        ["s2", ["/x"]],
        ["s1", ["/y"]],
      ]
    )
  })

  it("settle exactly what a claim names, so that old work which comes later is still shown", () => {
    const note = (name, hours) => ({
      ...{ name, status: "working", where: "", text: "" },
      changedAt: NOW - hours * 3600_000,
    })
    const at = (keys) =>
      lanesOf(
        facts({
          notes: [note("n", 30), note("o", 40), note("p", 50)],
          claims: [
            {
              ...{ lane: "leftovers", session: "s2", state: "done" },
              ...{ at: minutes(60), keys, text: "" },
            },
          ],
        }),
        NOW
      ).flatMap((l) => l.notes.map((n) => n.name))
    assert.deepEqual(at(["note:n", "note:o"]), ["p"])
    assert.deepEqual(at(["note:n", "note:o", "note:p"]), [])
  })

  it("show issues that somebody took as busy, and pull requests that were given back", () => {
    const issue = (number) => ({
      ...{ number, title: `issue ${number}`, url: "u", changedAt: NOW - 1e7 },
      labels: ["status: ready"],
    })
    const claim = (lane, state, keys) => ({
      ...{ lane, session: "s2", state, keys },
      ...{ at: minutes(60), text: "the owner decides" },
    })
    const state = all(
      facts({
        ktrader: {
          issues: [issue(5), issue(6), issue(7)],
          pulls: [pull(1, "claude/a", 90)],
        },
        // It took the issue an hour ago and still works.
        saves: [save("s2", { activeAt: minutes(1) })],
        claims: [
          claim("ktrader-issue-5", "taken", ["issue:ktrader:5"]),
          claim("ktrader-issue-6", "done", ["issue:ktrader:6"]),
          claim("ktrader-1", "done", ["pull:ktrader:1"]),
        ],
      }),
      NOW
    )
    const more = { now: NOW, problems: [], owner: [], outside: [] }
    const page = JSON.parse(list({ ...more, ...state }, true))
    assert.deepEqual(
      page.ready.map((i) => i.id),
      ["ktrader-issue-7"]
    )
    assert.ok(page.busy.some((b) => b.id === "ktrader-issue-5"))
    assert.equal(page.aside[0].word, "the owner decides")
    assert.match(list({ ...more, ...state }), /#1\]\(u\): the owner decides/)
  })

  it("have the notes that name their session at the top, not those that mention it below", () => {
    const note = (name, text) => ({
      ...{ name, status: "working", where: "", text },
      changedAt: NOW - 3600_000,
    })
    const lanes = lanesOf(
      facts({
        saves: [save("session_1", { folders: [folder("claude/a")] })],
        notes: [
          note("mine", "# mine\nWorktree: session_1\n\n## Done\n"),
          note("other", "# other\nStatus: working\n\n## Next\nAsk session_1\n"),
        ],
      }),
      NOW
    )
    assert.deepEqual(
      lanes.map((l) => [l.id, l.notes.map((n) => n.name)]),
      [
        ["session_1", ["mine"]],
        ["note-other", ["other"]],
      ]
    )
  })

  it("have a name of their own for each branch", () => {
    const branch = (name) => ({ name, title: name, ahead: 1, changedAt: NOW })
    const lanes = lanesOf(
      facts({
        ktrader: { branches: [branch("claude/a-b"), branch("claude-a/b")] },
      }),
      NOW
    )
    assert.equal(new Set(lanes.map((l) => l.id)).size, 2)
  })

  it("say in words how the checks of a pull request stand", () => {
    const run = (status, conclusion) => ({ name: "Test", status, conclusion })
    assert.equal(checksOf([]), "no checks")
    assert.equal(checksOf([run("completed", "success")]), "all green")
    assert.equal(
      checksOf([run("completed", "failure"), run("queued")]),
      "failed: Test"
    )
    assert.equal(
      checksOf([run("completed", "success"), run("queued")]),
      "1 of 2 still run"
    )
  })
})
