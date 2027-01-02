/** scripts/progress/lanes.mjs, list.mjs and facts.mjs: which work is one lane, and who has it. */
import assert from "node:assert/strict"
import { describe, it } from "node:test"

import "./progress-world.mjs"

const { checksOf } = await import("../../scripts/progress/facts.mjs")
const { keysOf, lanesOf: all } =
  await import("../../scripts/progress/lanes.mjs")
const { list } = await import("../../scripts/progress/list.mjs")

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
  ...{ repo: "ktrader", branch, bundle },
  ...{ path: `/${branch}`, clone: "/c", commit: `commit of ${branch}` },
})
/** What a claim that sees all of a lane has as its keys. */
const keysIn = (some, id) =>
  keysOf(all(some, NOW).lanes.find((l) => l.id === id))
const pull = (number, branch, changed = 60) => ({
  number,
  branch,
  title: `pull ${number}`,
  base: "main",
  url: "u",
  checks: "all green",
  head: `head of ${branch}`,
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
      ["pull-ktrader-2", false],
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
    assert.deepEqual(short(lanes), [["pull-ktrader-1", false]])
  })

  it("stay with the session that took them for as long as it works", () => {
    const at = (ago) =>
      lanesOf(
        facts({
          ktrader: { pulls: [pull(1, "claude/a")] },
          claims: [
            {
              lane: "pull-ktrader-1",
              session: "s2",
              state: "taken",
              at: minutes(300),
              keys: {},
            },
          ],
          saves: [save("s2", { state: "waiting", activeAt: minutes(ago) })],
        }),
        NOW
      ).find((l) => l.id === "pull-ktrader-1")
    assert.match(at(3).busy, /s2 took it/)
    assert.equal(at(30).busy, null)
  })

  it("end when they are given back as done, and open again when there is new work", () => {
    const at = (head, changed) =>
      lanesOf(
        facts({
          ktrader: { pulls: [{ ...pull(1, "claude/a", changed), head }] },
          claims: [
            {
              lane: "pull-ktrader-1",
              session: "s2",
              state: "done",
              at: minutes(60),
              settled: { "pull:ktrader:1": "seen" },
              text: "waits for the owner",
            },
          ],
        }),
        NOW
      ).length
    assert.equal(at("seen", 90), 0)
    // Also a commit that is older than the word "done", and was pushed after it.
    assert.equal(at("not seen", 90), 1)
  })

  it("open again when a session saves new work or its owner asks again, not when it only talks", () => {
    const at = (claimed, fields) =>
      lanesOf(
        facts({
          saves: [
            save("s1", { ...{ folders: [folder("claude/a")] }, ...fields }),
          ],
          claims: claimed && [
            {
              ...{ lane: "s1", session: "s2", state: "done" },
              ...{ at: minutes(90), text: "", settled: claimed },
            },
          ],
        }),
        NOW
      ).length
    const first = facts({
      saves: [save("s1", { folders: [folder("claude/a")], askedAt: "1" })],
    })
    const keys = keysIn(first, "s1")
    assert.equal(at(keys, { askedAt: "1", activeAt: minutes(1) }), 0)
    assert.equal(at(keys, { askedAt: "2" }), 1)
    const more = { ...folder("claude/a"), commit: "a new one" }
    assert.equal(at(keys, { askedAt: "1", folders: [more] }), 1)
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
      ["after-ktrader+claude+a", false],
      ["leftovers", false],
    ])
    assert.equal(lanes[1].notes.length, 2)
  })

  it("keep an old branch that a session holds out of the leftovers", () => {
    const branch = (name, hours) => ({
      ...{ name, title: name, ahead: 1, sha: name },
      changedAt: NOW - hours * 3600_000,
    })
    const at = (ago) =>
      lanesOf(
        facts({
          ktrader: {
            branches: [branch("x", 25), branch("y", 90), branch("z", 91)],
          },
          saves: [save("s2", { state: "waiting", activeAt: minutes(ago) })],
          claims: [
            {
              ...{ lane: "branch-ktrader+x", session: "s2", state: "taken" },
              ...{ at: minutes(300), keys: {} },
            },
          ],
        }),
        NOW
      )
    const lanes = at(1).filter((l) => l.kind !== "session")
    assert.deepEqual(short(lanes), [
      ["branch-ktrader+x", true],
      ["leftovers", false],
    ])
    assert.deepEqual(
      lanes[1].branches.map(({ name }) => name),
      ["y", "z"]
    )
    // Its session is quiet: it is free again, like the others.
    const [left] = at(30).filter((l) => l.kind !== "session")
    assert.equal(left.branches.length, 3)
  })

  it("are one lane for all sessions with the same branch, whoever took over from whom", () => {
    const taken = (lane, session, ago) => ({
      ...{ lane, session, state: "taken", at: minutes(ago), keys: {} },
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
    assert.deepEqual(short(lanesOf(early, NOW)), [["s1", true]])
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
                ...{ lane: "pull-ktrader-1", session: "s2", state: "taken" },
                ...{ at: minutes(10), keys: {} },
              },
            ],
            saves: [save("s2", { state, activeAt: minutes(2) })],
          }),
          NOW
        )
      ).find(([id]) => id === "pull-ktrader-1")
    assert.deepEqual(at("working"), ["pull-ktrader-1", true])
    assert.deepEqual(at("limit"), ["pull-ktrader-1", false])
  })

  it("keep a session for 20 minutes after its turn, and for longer when a folder could not be saved", () => {
    const at = (ago, problems, leftOut = []) =>
      short(
        lanesOf(
          facts({
            ktrader: { pulls: [pull(1, "claude/a")] },
            saves: [
              save("s1", {
                ...{ state: "waiting", activeAt: minutes(ago), problems },
                folders: [{ ...folder("claude/a", null), leftOut }],
              }),
            ],
          }),
          NOW
        )
      )
    assert.deepEqual(at(5, []), [["s1", true]])
    assert.deepEqual(at(25, []), [["pull-ktrader-1", false]])
    assert.deepEqual(at(25, ["/x: too large"]), [["s1", false]])
    assert.deepEqual(at(25, [], ["big.csv (too large)"]), [["s1", false]])
    const secret = [".env (holds secrets, by its name)"]
    assert.deepEqual(at(25, [], secret), [["pull-ktrader-1", false]])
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
    const notes = [note("n", 30), note("o", 40), note("p", 50)]
    const seen = keysIn(facts({ notes }), "leftovers")
    const at = (names) =>
      lanesOf(
        facts({
          notes,
          claims: [
            {
              ...{ lane: "leftovers", session: "s2", state: "done" },
              ...{ at: minutes(60), text: "" },
              settled: Object.fromEntries(
                names.map((name) => [name, seen[name]])
              ),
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
    const claim = (lane, state, settled) => ({
      ...{ lane, session: "s2", state, settled },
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
          claim("issue-ktrader-5", "taken", {}),
          claim("issue-ktrader-6", "done", {
            "issue:ktrader:6": String(NOW - 1e7),
          }),
          claim("pull-ktrader-1", "done", {
            "pull:ktrader:1": "head of claude/a",
          }),
        ],
      }),
      NOW
    )
    const more = { now: NOW, problems: [], owner: [], outside: [] }
    const page = JSON.parse(list({ ...more, ...state }, true))
    assert.deepEqual(
      page.ready.map((i) => i.id),
      ["issue-ktrader-7"]
    )
    assert.ok(page.busy.some((b) => b.id === "issue-ktrader-5"))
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

  it("have no note that only names a repository, or a branch with a longer name", () => {
    const note = (name, text) => ({
      ...{ name, status: "working", where: "", text: `# ${name}\n${text}\n` },
      changedAt: NOW - 3600_000,
    })
    const branches = ["ktrader-data", "claude/a", "claude/b.c"]
    const lanes = lanesOf(
      facts({
        saves: [save("session_1", { folders: branches.map((b) => folder(b)) })],
        notes: [
          note("repository", "In ktrader-data, see ktrader-data#1."),
          note(
            "longer",
            "Branches claude/a-b, claude/a/b, x/claude/a and claude/b"
          ),
          note("other-dot", "Branch claude/bxc"),
          note("sentence", "It is on claude/a."),
          note("remote", "See origin/claude/a"),
          note("dot", "`claude/b.c`"),
        ],
      }),
      NOW
    )
    assert.deepEqual(
      Object.fromEntries(lanes.map((l) => [l.id, l.notes.map((n) => n.name)])),
      {
        session_1: ["sentence", "remote", "dot"],
        "note-repository": ["repository"],
        "note-longer": ["longer"],
        "note-other-dot": ["other-dot"],
      }
    )
  })

  it("are no empty lane for a merged branch whose note belongs to a session", () => {
    const lanes = lanesOf(
      facts({
        ktrader: { merged: ["claude/a"] },
        saves: [save("session_1", { folders: [folder("claude/b")] })],
        notes: [
          {
            ...{ name: "n", status: "working", where: "claude/a" },
            ...{ text: "# n\nBy session_1\n", changedAt: NOW - 3600_000 },
          },
        ],
      }),
      NOW
    )
    assert.deepEqual(
      lanes.map((l) => [l.id, l.notes.length]),
      [["session_1", 1]]
    )
  })

  it("have a name of their own for each branch and pull request", () => {
    const branch = (name) => ({ name, title: name, ahead: 1, changedAt: NOW })
    const other = {
      ...{ repo: "ktrader-data", merged: [], branches: [], issues: [] },
      pulls: [pull(5, "claude/c")],
    }
    const some = facts({
      ktrader: {
        branches: ["claude/a-b", "claude-a/b", "data-5"].map(branch),
      },
    })
    some.repositories.push(other)
    const lanes = lanesOf(some, NOW)
    assert.equal(new Set(lanes.map((l) => l.id)).size, 4)
  })

  it("have what a session did in their folders, whoever that is, and not what else it does", () => {
    const row = (branch, lane) => ({ ...folder(branch), lane, whole: true })
    const claim = (state, ago) => ({
      ...{ lane: "s1", session: "s2", state, at: minutes(ago), keys: {} },
      ...{ title: "the task of s1", text: "half of it" },
    })
    const worker = save("s2", {
      ...{ title: "resume", activeAt: minutes(1) },
      folders: [folder("claude/own"), row("main-saved-0", "s1")],
    })
    const old = save("s1", { folders: [folder("main")] })
    const at = (claims) => lanesOf(facts({ saves: [worker, old], claims }), NOW)
    // It gave the lane back a minute ago, and still works on something else.
    const free = at([claim("free", 1)])
    assert.deepEqual(short(free), [
      ["s2", true],
      ["s1", false],
    ])
    assert.deepEqual(
      free[1].saves.map((part) => part.id),
      ["s2@s1", "s1"]
    )
    assert.equal(free[1].title, "the task of s1")
    assert.equal(free[1].lastWord, "half of it")
    // While it has the lane, its other work is one with it.
    assert.deepEqual(short(at([claim("taken", 5)])), [["s1", true]])
  })

  it("keep what a session had on a machine that is gone for that session while it works", () => {
    const at = (ago) =>
      all(
        facts({
          saves: [
            save("s1", { activeAt: minutes(ago), folders: [folder("main")] }),
            save("s1.m1", {
              ...{ of: "s1", activeAt: minutes(200) },
              folders: [folder("claude/a")],
            }),
          ],
        }),
        NOW
      ).lanes
    const [, waits] = at(3)
    assert.match(waits.busy, /s1 is at work/)
    assert.equal(waits.waitsFor, "s1")
    assert.deepEqual(short(at(30)), [["s1", false]])
  })

  it("show a copy from the owner's computer again when it changed", () => {
    const at = (sha) => {
      const copy = { folder: "f", repo: "ktrader", branch: "x", sha }
      return lanesOf(
        facts({
          copies: [{ ...copy, ref: "refs/wip/main-checkout" }],
          claims: [
            {
              ...{ lane: "copy-main-checkout", session: "s2", state: "done" },
              ...{ at: minutes(60), text: "" },
              settled: { "copy:refs/wip/main-checkout": "one" },
            },
          ],
        }),
        NOW
      ).length
    }
    assert.equal(at("one"), 0)
    assert.equal(at("two"), 1)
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
