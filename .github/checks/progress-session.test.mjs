/** scripts/progress.mjs as a whole: a session is saved, and another one goes on with it. */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import * as world from "./progress-world.mjs"

const { KEY, SESSION, ask, clone, commit, git, home, program } = world
const { queued, say, settings, top, use, write } = world
const { list, open } = await import("../../scripts/progress/lanes.mjs")
const { giveBack, take } = await import("../../scripts/progress/take.mjs")
const { withoutKeys } = await import("../../scripts/progress/keys.mjs")
const { Store } = await import("../../scripts/progress/store.mjs")
const { Session, Transcript } = await import("../../scripts/progress/words.mjs")
const { trouble } = await import("../../scripts/progress.mjs")

describe("the words of a session", () => {
  it("are those of the owner and of the agent, without results of tools and without keys", () => {
    const path = join(top, "words.jsonl")
    writeFileSync(
      path,
      ask("Build it") +
        ask("harness text", { isMeta: true }) +
        ask("<task-notification>done</task-notification>") +
        queued("Merge it too", "human") +
        queued("a report of a subagent", "peer") +
        ask([{ type: "tool_result", content: "SECRET RESULT" }]) +
        ask("a summary", { isCompactSummary: true }) +
        say("I build it", "tool_use") +
        "{ not json\n"
    )
    const session = new Session(path)
    const first = session.read(Date.now())
    assert.equal(first.title, "Merge it too")
    assert.match(first.text, /Build it[\s\S]*Merge it too/)
    assert.equal(first.state, "working")
    assert.match(first.text, /I build it[\s\S]*a summary/)
    assert.doesNotMatch(
      first.text,
      /SECRET RESULT|harness text|task-notification|report of a subagent/
    )

    // A line that is half written is read when the rest is there.
    const rest = say(`It is built, with ${KEY}`)
    appendFileSync(path, rest.slice(0, 30))
    assert.equal(session.read(Date.now()).state, "working")
    appendFileSync(path, rest.slice(30))
    const second = session.read(Date.now())
    assert.equal(second.state, "waiting")
    assert.match(second.text, /It is built, with \[a key was here\]/)
    assert.equal(withoutKeys("nothing"), "nothing")
  })

  it("have the first request also after many others, and no half keys where a text is cut", () => {
    const path = join(top, "long.jsonl")
    const many = Array.from({ length: 60 }, (_, n) => ask(`message ${n}`))
    writeFileSync(
      path,
      ask("The task of it all") +
        many.join("") +
        say("x".repeat(3990) + ` ${KEY}`)
    )
    const { text } = new Session(path).read(Date.now())
    assert.match(text, /The task of it all[\s\S]*message 59/)
    assert.doesNotMatch(text, /message 3\n/)
    assert.doesNotMatch(text, /ghp_/)
  })

  it("name the folders that the session worked in, by its commands and its edits", () => {
    const path = join(top, "folders.jsonl")
    const bash = (command) => use("Bash", { command }, { cwd: "/w" })
    writeFileSync(
      path,
      ask("Go", { cwd: "/w" }) +
        bash("cd /one && ls; git -C ../two status") +
        bash('W="/three/x"; cd "$W"; cat /only/read.txt') +
        use("Edit", { file_path: "/four/a.ts" }, { cwd: "/w" }) +
        use("Read", { file_path: "/only/read.ts" }, { cwd: "/w" })
    )
    const { folders, startedAt } = new Session(path).read(Date.now())
    assert.deepEqual(folders.sort(), [
      ...["/four/a.ts", "/one", "/three/x", "/two", "/w"],
    ])
    assert.equal(startedAt, Date.parse("2026-12-30T06:00:00Z"))
  })

  it("say that the account has no usage left", () => {
    const path = join(top, "limit.jsonl")
    writeFileSync(
      path,
      ask("Go on") +
        say("You've hit your session limit · resets 3pm", null, {
          isApiErrorMessage: true,
        })
    )
    assert.equal(new Transcript(path).read().state, "limit")
  })
})

describe("the program", () => {
  const nothing = (repo) =>
    Promise.resolve({
      ...{ repo, pulls: [], merged: [], outside: [] },
      ...{ branches: [], issues: [] },
    })
  const LATER = 30 * 60_000
  const projects = join(home, ".claude", "projects", "p")
  const transcript = join(projects, `${SESSION}.jsonl`)
  const saver = join(settings.KTRADER_PROGRESS_HOME, "saver.json")
  const session = (text, id = SESSION) => {
    mkdirSync(projects, { recursive: true })
    writeFileSync(join(projects, `${id}.jsonl`), text)
  }
  const reader = (name) => new Store(join(top, name)).open()
  /** The folders of a lane that `take` made, without its clones. */
  const placesOf = (lane) =>
    readdirSync(lane)
      .filter((name) => /^ktrader-\d/.test(name))
      .sort()
      .map((name) => join(lane, name))
  afterEach(world.endSaver)

  it("saves a session, and one other session gets all of it back", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/side")
    write(folder, { "side.txt": "side\n" })
    commit(folder, "on the side")
    git(folder, "switch", "-q", "-c", "claude/work", "origin/main")
    write(folder, { "a.txt": "stashed\n" })
    git(folder, "stash")
    write(folder, { "b.txt": "b\n" })
    commit(folder, "not pushed")
    write(folder, { "a.txt": "not committed\n", "new.txt": "new\n" })
    session(
      ask("Build the thing", {
        cwd: folder,
        timestamp: "2020-01-01T00:00:00Z",
      }) + say("Half of it is there", "tool_use")
    )

    const started = program(["start"])
    assert.equal(started.stderr, "")
    assert.match(started.stdout, /Saved: progress\/11111111/)
    assert.match(started.stdout, /3 parts with work that GitHub does not have/)
    assert.equal(program(["check"]).status, 0)

    const store = await reader("reader")
    const later = Date.now() + LATER
    const state = await open(store, later, nothing)
    const page = list(state)
    assert.match(
      page,
      new RegExp(`\\*\\*${SESSION}\\*\\* \\(session\\): Build the thing`)
    )
    assert.equal(JSON.parse(list(state, true)).free[0].id, SESSION)

    // Both read one folder at the same time, and only one gets the lane.
    const answers = await Promise.allSettled([
      take(store, SESSION, "s2", later, nothing),
      take(await reader("reader"), SESSION, "s3", later, nothing),
    ])
    const won = answers.filter((answer) => answer.status === "fulfilled")
    assert.equal(
      won.length,
      1,
      JSON.stringify(answers.map((a) => String(a.reason)))
    )
    assert.match(
      answers.find((a) => a.status === "rejected").reason.message,
      /took/
    )

    const lane = join(settings.KTRADER_WORK, SESSION)
    const brief = readFileSync(join(lane, "BRIEF.md"), "utf8")
    assert.match(brief, /Build the thing[\s\S]*Half of it is there/)
    const [place] = placesOf(lane)
    assert.equal(git(place, "branch", "--show-current"), "claude/work")
    assert.equal(git(place, "log", "-1", "--format=%s"), "not pushed")
    assert.equal(readFileSync(join(place, "a.txt"), "utf8"), "not committed\n")
    assert.match(git(place, "status", "--porcelain"), /M a\.txt\n\?\? new\.txt/)
    assert.equal(git(place, "show", "claude/side:side.txt"), "side")
    assert.equal(git(place, "show", "stash@{0}:a.txt"), "stashed")

    // The winner asks again: its folder stays as it is, with what it did since.
    writeFileSync(join(place, "since.txt"), "since\n")
    const winner = answers[0].status === "fulfilled" ? "s2" : "s3"
    assert.match(
      await take(store, SESSION, winner, later, nothing),
      /yours already/
    )
    assert.ok(existsSync(join(place, "since.txt")))
    // Somebody else, after the winner was quiet for long, gets a folder of their own.
    await take(store, SESSION, "s4", later + 2 * LATER, nothing)
    assert.ok(existsSync(join(place, "since.txt")))
    assert.ok(existsSync(join(`${lane}-2`, "BRIEF.md")))
    // And only that one can give it back.
    const end = later + 2 * LATER
    await assert.rejects(
      giveBack(store, SESSION, winner, "done", "", end),
      /s4 took it/
    )
    await assert.rejects(giveBack(store, "no-lane", "s4", "done", "", end))
    // The session itself hears of it, once.
    assert.equal(program(["save"]).status, 0)
    const prompt = JSON.stringify({
      ...{ session_id: SESSION, transcript_path: transcript },
      hook_event_name: "PostToolUse",
    })
    assert.match(
      program(["hook"], { input: prompt }).stdout,
      /s4 took over the work of this session/
    )
    assert.equal(program(["hook"], { input: prompt }).stdout, "")

    await giveBack(store, SESSION, "s4", "done", "built", end)
    const left = (await open(store, end, nothing)).lanes
    assert.ok(!left.some((l) => l.kind === "session"))
  })

  it("puts a merge, a branch without a commit, and files without their commits back", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/theirs")
    write(folder, { "a.txt": "theirs\n" })
    commit(folder, "theirs")
    git(folder, "switch", "-q", "-c", "claude/merge", "origin/main")
    write(folder, { "a.txt": "ours\n" })
    commit(folder, "ours")
    assert.throws(() => git(folder, "merge", "claude/theirs"))
    const empty = clone()
    git(empty, "switch", "-q", "--orphan", "claude/empty")
    write(empty, { "first.txt": "first\n" })
    const secret = clone()
    git(secret, "switch", "-q", "-c", "claude/secret")
    write(secret, { "c.txt": `${world.OTHER_KEY}\n`, "d.txt": "work\n" })
    commit(secret, "with a key")
    session(
      [folder, empty, secret].map((cwd) => ask("Merge it", { cwd })).join(""),
      "merge"
    )
    const env = { CLAUDE_CODE_SESSION_ID: "merge" }
    assert.equal(program(["start"], { env }).stderr, "")

    const later = Date.now() + LATER
    const store = await reader("reader-3")
    const text = await take(store, "merge", "s5", later, nothing)
    assert.doesNotMatch(text, /NOT PUT BACK/)
    const places = placesOf(join(settings.KTRADER_WORK, "merge"))
    const on = (branch) =>
      places.find((p) => git(p, "branch", "--show-current") === branch)
    const merge = on("claude/merge")
    assert.match(git(merge, "status"), /still merging/)
    commit(merge, "merged")
    assert.equal(git(merge, "log", "-1", "--format=%p").split(" ").length, 2)
    assert.equal(
      git(on("claude/empty"), "status", "--porcelain"),
      "?? first.txt"
    )
    assert.throws(() => git(on("claude/empty"), "rev-parse", "HEAD"))
    assert.equal(
      git(on("claude/secret"), "status", "--porcelain"),
      "?? c.txt\n?? d.txt"
    )
  })

  it("puts back all that it can when one part fails, and says which one is missing", async () => {
    const store = await reader("reader-4")
    const status = {
      ...{ version: 1, session: "broken", machine: "cloud", title: "t" },
      ...{ state: "limit", activeAt: new Date().toISOString() },
      ...{ rest: [], leftOut: [], problems: [] },
      folders: ["0.bundle", "1.bundle"].map((bundle) => ({
        ...{
          path: `/${bundle}`,
          name: "x",
          repo: "ktrader",
          branch: "claude/x",
        },
        ...{ bundle, needs: [], merge: [], leftOut: [], unpushed: 1 },
      })),
    }
    await store.save(
      "broken",
      {
        "status.json": JSON.stringify(status),
        "progress.md": "words",
        "0.bundle": "not a bundle",
      },
      "a save"
    )
    const now = Date.now()
    const text = await take(store, "broken", "s6", now, nothing)
    assert.equal(text.match(/NOT PUT BACK/g).length, 2)
    const folder = join(settings.KTRADER_WORK, "broken")
    assert.match(readFileSync(join(folder, "BRIEF.md"), "utf8"), /words/)
    // A take that ended before the brief was there starts again, in a new folder.
    rmSync(join(folder, "BRIEF.md"))
    await take(store, "broken", "s6", now, nothing)
    assert.ok(existsSync(join(`${folder}-2`, "BRIEF.md")))
  })

  it("starts again with a commit in the cloud, and works in no repository but the right one", async () => {
    const root = join(home, "clones")
    mkdirSync(root, { recursive: true })
    const main = join(root, "ktrader")
    git(root, "clone", "-q", `file://${world.hub}/ktrader.git`, main)
    const tree = join(root, "tree")
    git(main, "worktree", "add", "-q", "-b", "claude/tree", tree)
    session(ask("Work in the tree", { cwd: tree }))
    const env = {
      ...{ CLAUDE_CODE_REMOTE: "true" },
      CLAUDE_CODE_REMOTE_SESSION_ID: "cse_cloud",
    }
    const started = program(["start"], { env })
    assert.equal(started.stderr, "")
    assert.match(started.stdout, /progress\/session_cloud/)
    await world.endSaver()

    // git gives its hooks GIT_DIR and GIT_INDEX_FILE. The saver must not get them.
    write(tree, { "b.txt": "b\n" })
    git(tree, "add", "-A")
    execFileSync("git", ["commit", "-q", "-m", "in the tree"], {
      ...{ cwd: tree, env: { ...settings, ...env }, stdio: "pipe" },
    })
    assert.ok(existsSync(saver), "the commit started no saver")
    write(main, { "a.txt": "in the clone\n" })
    write(tree, { "a.txt": "in the tree\n" })
    assert.equal(program(["save"], { env }).stderr, "")
    assert.equal(git(main, "config", "core.bare"), "false")
    assert.equal(git(main, "status", "--porcelain"), "M a.txt")

    const store = await reader("reader-5")
    await store.fetch()
    const { commit: saved } = (await store.names("saves")).find(
      ({ name }) => name === "session_cloud"
    )
    const { folders } = await store.json(saved, "status.json")
    assert.deepEqual(
      folders
        .filter(({ path }) => path.startsWith(root))
        .map(({ name, branch, unpushed, changed }) => [
          ...[name, branch, unpushed, changed],
        ]),
      [
        ["ktrader", "main", 0, 1],
        ["tree", "claude/tree", 1, 1],
      ]
    )
  })

  it("sends a bundle that did not change only once", async () => {
    const store = await reader("one-session.git")
    const bundle = randomBytes(3_000_000)
    const size = () =>
      Number(
        /size-pack: (\d+)/.exec(
          git(settings.KTRADER_PROGRESS_REMOTE, "count-objects", "-v")
        )[1]
      )
    git(settings.KTRADER_PROGRESS_REMOTE, "config", "receive.unpackLimit", "1")
    const sizes = []
    for (const words of ["one", "two", "three"]) {
      await store.save(
        "same",
        { "progress.md": words, "0.bundle": bundle },
        "s"
      )
      sizes.push(size())
    }
    assert.ok(sizes[2] - sizes[0] < 100, String(sizes))
  })

  it("starts from a hook of Claude Code, and never stops the session", () => {
    session(ask("Build the thing"))
    const input = JSON.stringify({
      ...{ session_id: SESSION, transcript_path: transcript },
      hook_event_name: "SessionStart",
    })
    const hook = program(["hook"], { input })
    assert.equal(hook.status, 0)
    assert.match(hook.stdout, /saved every 150 seconds to progress\/11111111/)
    assert.ok(existsSync(saver))
    assert.equal(program(["hook"], { input: "not json" }).status, 0)
  })

  it("tells the agent when its work is not safe, and what to do", () => {
    const now = Date.now()
    assert.equal(trouble({ savedAt: now - 1000, problem: null }, now), "")
    assert.match(
      trouble({ savedAt: now - 300_000 }, now),
      /NOT safe.*5 minutes ago/
    )
    assert.match(
      trouble({ problem: "error: 403" }, now),
      /Nothing of this session is saved yet.*add_repo/
    )
  })

  it("is what the hooks of this repository call", () => {
    const { hooks } = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("../../.claude/settings.json", import.meta.url)),
        "utf8"
      )
    )
    for (const event of [
      "SessionStart",
      "UserPromptSubmit",
      "PostToolUse",
      "Stop",
      "StopFailure",
    ])
      assert.match(
        hooks[event][0].hooks[0].command,
        /scripts\/progress\.mjs" hook$/
      )
  })
})
