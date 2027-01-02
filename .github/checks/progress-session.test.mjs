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
  utimesSync,
  writeFileSync,
} from "node:fs"
import { basename, join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import * as world from "./progress-world.mjs"

const { KEY, SESSION, ask, clone, commit, git, home, program } = world
const { queued, say, settings, top, use, write } = world
const { list, open } = await import("../../scripts/progress/list.mjs")
const { giveBack, take } = await import("../../scripts/progress/take.mjs")
const { lookAt } = await import("../../scripts/progress/folder.mjs")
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
        bash("cd /one && cd deeper && ls; git -C /two status") +
        bash('W="/three/x"; cd "$W"; cat /named/read.txt') +
        bash('cd "$HOME/four" && git commit -m x') +
        bash("T=~/five; cd ${T}/x; sed -i s/a/b/ /named/a.txt") +
        bash("pnpm --dir /named/b test > /named/c.log") +
        use("Edit", { file_path: "/six/a.ts" }, { cwd: "/w" }) +
        use("Read", { file_path: "/only/read.ts" }, { cwd: "/w" })
    )
    const said = new Session(path).read(Date.now())
    const { HOME } = process.env
    for (const folder of [
      ...["/w", "/one", "/one/deeper", "/two", "/three/x", "/six/a.ts"],
      ...[`${HOME}/four`, `${HOME}/five/x`],
    ])
      assert.ok(said.folders.includes(folder), folder)
    // It may only have read these. They count when something changed there.
    for (const name of ["read.txt", "a.txt", "b", "c.log"]) {
      assert.ok(said.mentioned.includes(`/named/${name}`), name)
      assert.ok(!said.folders.includes(`/named/${name}`), name)
    }
    assert.ok(!JSON.stringify(said).includes("/only/read.ts"))
    assert.equal(said.startedAt, Date.parse("2026-12-30T06:00:00Z"))
  })

  it("have the folders of a subagent for as long as the session lives, its words for a day", () => {
    const path = join(top, "agents.jsonl")
    writeFileSync(path, ask("Go", { cwd: "/w" }))
    const agents = join(top, "agents", "subagents")
    mkdirSync(agents, { recursive: true })
    const agent = join(agents, "agent-1.jsonl")
    writeFileSync(agent, ask("Look at it", { cwd: "/of/the/agent" }))
    const now = Date.now()
    const read = () => new Session(path).read(now)
    assert.match(read().text, /Look at it/)
    const before = new Date(now - 25 * 3600_000)
    utimesSync(agent, before, before)
    assert.ok(read().folders.includes("/of/the/agent"))
    assert.doesNotMatch(read().text, /Look at it/)
  })

  it("have what the owner gives a command, and no new turn for one that ends the session", () => {
    const path = join(top, "commands.jsonl")
    const command = (name, words) =>
      ask(
        `<command-name>/${name}</command-name>\n<command-args>${words}</command-args>`
      )
    writeFileSync(
      path,
      command("write", "the text of the page") +
        say("Here") +
        command("exit", "")
    )
    const { title, state } = new Session(path).read(Date.now())
    assert.equal(title, "/write the text of the page")
    assert.equal(state, "waiting")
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
      .filter((name) => /^ktrader(?:-\d|$)/.test(name))
      .sort()
      .map((name) => join(lane, name))
  afterEach(() => world.endSaver())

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
    const end = { now: later + 2 * LATER, from: nothing }
    await assert.rejects(
      giveBack(store, SESSION, winner, "done", "", end),
      /s4 took it/
    )
    await assert.rejects(giveBack(store, "no-lane", "s4", "done", "", end))
    // The session itself hears of it, once.
    assert.match(
      program(["save"]).stdout,
      /s4 took over the work of this session/
    )
    const prompt = JSON.stringify({
      ...{ session_id: SESSION, transcript_path: transcript },
      hook_event_name: "PostToolUse",
    })
    assert.equal(program(["hook"], { input: prompt }).stdout, "")

    // What is only in its folders would be out of sight.
    await assert.rejects(
      giveBack(store, SESSION, "s4", "done", "built", end),
      /1 commits and 2 files[\s\S]*claude\/side[\s\S]*stash[\s\S]*--drop/
    )
    await giveBack(store, SESSION, "s4", "done", "built", {
      ...end,
      drop: true,
    })
    const left = (await open(store, end.now, nothing)).lanes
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
    // git has no place for the branches "fix" and "fix/more" in one clone.
    const names = ["claude/fix", "claude/fix/more"].map((name) => {
      const place = clone()
      git(place, "switch", "-q", "-c", name)
      mkdirSync(join(place, "ignored"))
      write(place, { "ignored/forced.txt": "forced\n" })
      git(place, "add", "-f", "ignored/forced.txt")
      return place
    })
    session(
      [folder, empty, secret, ...names]
        .map((cwd) => ask("Merge it", { cwd }))
        .join(""),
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
    const forced = places.filter((p) =>
      existsSync(join(p, "ignored", "forced.txt"))
    )
    assert.equal(forced.length, 2)
    for (const place of forced)
      assert.equal(git(place, "status", "--porcelain"), "A ignored/forced.txt")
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

  it("hides the gigabytes of ktrader-data, and never work that lies in them", async () => {
    const notes = world.cloneOf("ktrader-data")
    git(notes, "switch", "-q", "-c", "claude/notes")
    write(notes, { "notes/a.md": "changed\n" })
    const data = world.cloneOf("ktrader-data")
    git(data, "switch", "-q", "-c", "claude/data")
    write(data, { "data/large.txt": "changed\n", "data/new.txt": "new\n" })
    session(ask("Work", { cwd: notes }) + ask("More", { cwd: data }))
    program(["start"])
    await world.endSaver()
    const store = await reader("reader-data")
    const text = await take(
      store,
      SESSION,
      "s7",
      Date.now() + 9 * LATER,
      nothing
    )
    assert.match(text, /`data\/` of ktrader-data is hidden/)
    const places = [...text.matchAll(/^- (\S+): branch (claude\/\w+),/gm)]
    const placeOf = (branch) => places.find(([, , name]) => name === branch)[1]

    const slim = placeOf("claude/notes")
    assert.ok(!existsSync(join(slim, "data")))
    assert.equal(git(slim, "status", "--porcelain"), "M notes/a.md")
    // Hidden is not deleted: a save of this folder says nothing of it.
    assert.deepEqual(
      (await lookAt({ path: slim, repo: "ktrader-data" })).files,
      ["M\tnotes/a.md"]
    )
    const whole = placeOf("claude/data")
    assert.equal(
      git(whole, "status", "--porcelain"),
      "M data/large.txt\n?? data/new.txt"
    )
    assert.equal(
      readFileSync(join(whole, "data", "large.txt"), "utf8"),
      "changed\n"
    )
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

  it("keeps the last good copy of a folder that git cannot read any more", async () => {
    const folder = clone()
    write(folder, { "a.txt": "work\n" })
    session(ask("Work", { cwd: folder }), "breaks")
    const env = { CLAUDE_CODE_SESSION_ID: "breaks" }
    assert.equal(program(["start"], { env }).stderr, "")
    const store = await reader("reader-6")
    const row = async () => {
      await store.fetch()
      const { commit: saved } = (await store.names("saves")).find(
        ({ name }) => name === "breaks"
      )
      const { folders } = await store.json(saved, "status.json")
      const [first] = folders.filter(({ path }) => path === folder)
      return { ...first, bytes: await store.file(saved, first.bundle) }
    }
    const good = await row()
    assert.equal(good.old, undefined)
    const index = join(folder, ".git", "index")
    const before = readFileSync(index)
    writeFileSync(index, "broken")
    for (let n = 0; n < 2; n++) {
      const save = program(["save"], { env })
      assert.equal(save.status, 1)
      assert.match(save.stderr, /NOT safe.*index/)
      const kept = await row()
      assert.ok(kept.old)
      assert.ok(kept.bytes.equals(good.bytes))
      // Also when the saver starts again and has to read the last save from GitHub.
      await world.endSaver()
    }
    writeFileSync(index, before)
    write(folder, { "a.txt": "more work\n" })
    assert.equal(program(["save"], { env }).stderr, "")
    assert.equal((await row()).old, undefined)
  })

  it("keeps what a cloud session had on a machine that is gone, and gives it back to it", async () => {
    const root = join(home, "machine")
    mkdirSync(root, { recursive: true })
    const folder = join(root, "ktrader")
    const fresh = () =>
      git(root, "clone", "-q", `file://${world.hub}/ktrader.git`, folder)
    fresh()
    write(folder, { "lost.txt": "only here\n" })
    session(ask("Work", { cwd: folder }), "moved")
    const env = {
      ...{ CLAUDE_CODE_REMOTE: "true", CLAUDE_CODE_SESSION_ID: "moved" },
      CLAUDE_CODE_REMOTE_SESSION_ID: "cse_moved",
    }
    assert.equal(program(["start"], { env }).stderr, "")
    await world.endSaver()
    rmSync(folder, { recursive: true })
    fresh()

    const state = join(home, "state-2")
    const there = { env: { ...env, KTRADER_PROGRESS_HOME: state } }
    const started = program(["start"], there)
    assert.equal(started.stderr, "")
    const lane = /take (session_moved\.\w+)`/.exec(started.stdout)[1]
    assert.doesNotMatch(program(["save"], there).stdout, /another machine/)
    const store = await reader("reader-7")
    const now = Date.now()
    await assert.rejects(
      take(store, lane, "s9", now, nothing),
      /session_moved is at work/
    )
    await take(store, lane, "session_moved", now, nothing)
    // The home of the tests has folders of other tests too.
    const place = placesOf(join(settings.KTRADER_WORK, lane)).find((one) =>
      existsSync(join(one, "lost.txt"))
    )
    assert.equal(readFileSync(join(place, "lost.txt"), "utf8"), "only here\n")
    await world.endSaver(state)
  })

  it("does not lose what happens to a lane between take and done, nor open it again after", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/shared")
    write(folder, { "one.txt": "one\n" })
    session(ask("Build it", { cwd: folder }) + say("Half", null), "first")
    const first = { env: { CLAUDE_CODE_SESSION_ID: "first" } }
    assert.equal(program(["start"], first).stderr, "")
    const store = await reader("reader-8")
    let now = Date.now() + LATER
    const at = () => ({ now, from: nothing })
    await take(store, "first", "second", now, nothing)
    const lane = join(settings.KTRADER_WORK, "first")
    const [place] = placesOf(lane)
    commit(place, "one")
    git(place, "push", "-q", "origin", "claude/shared")

    // The first session goes on all the same.
    write(folder, { "after-take.txt": "new\n" })
    assert.equal(program(["save"], first).stderr, "")
    now += 60_000
    await assert.rejects(
      giveBack(store, "first", "second", "done", "built", at()),
      /session:first changed after you took the lane/
    )
    assert.match(
      await take(store, "first", "second", now, nothing),
      /yours already[\s\S]*Somebody saved more of it since/
    )
    const [more] = placesOf(`${lane}-2`)
    assert.ok(existsSync(join(more, "after-take.txt")))
    rmSync(join(more, "after-take.txt"))
    rmSync(join(more, "one.txt"))
    git(more, "switch", "-q", "--detach", "origin/main")
    await giveBack(store, "first", "second", "done", "built", at())
    // Without the lanes of other tests.
    const ids = async (time) =>
      (await open(store, time, nothing)).lanes
        .map((l) => l.id)
        .filter((id) => /^(?:first|second)$/.test(id))
    assert.deepEqual(await ids(now), [])

    // The branch is merged and gone. The folders of the second session hold nothing new.
    git(place, "push", "-q", "origin", "--delete", "claude/shared")
    git(place, "fetch", "-q", "--prune")
    session(ask("Resume") + say("Done"), "second")
    const second = { env: { CLAUDE_CODE_SESSION_ID: "second" } }
    assert.equal(program(["start"], second).stderr, "")
    assert.deepEqual(await ids(Date.now() + LATER), [])
    // A file that nobody needs stays out of the saves once it was dropped.
    write(place, { "junk.txt": "junk\n" })
    assert.equal(program(["save"], second).stderr, "")
    assert.deepEqual(await ids(Date.now() + LATER), ["first"])
    await take(store, "first", "second", Date.now() + LATER, nothing)
    const end = { now: Date.now() + LATER, from: nothing }
    await assert.rejects(giveBack(store, "first", "second", "done", "", end))
    await giveBack(store, "first", "second", "done", "", { ...end, drop: true })
    write(place, { "more.txt": "more\n" })
    assert.equal(program(["save"], second).stderr, "")
    assert.deepEqual(await ids(Date.now() + LATER), ["first"])
    rmSync(join(place, "more.txt"))
    assert.equal(program(["save"], second).stderr, "")
    assert.deepEqual(await ids(Date.now() + LATER), [])
  })

  it("puts a folder that was on no branch back on one that says so", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "--detach")
    write(folder, { "loose.txt": "loose\n" })
    commit(folder, "on no branch")
    session(ask("Look around", { cwd: folder }) + say("Half"), "on-none")
    const own = { env: { CLAUDE_CODE_SESSION_ID: "on-none" } }
    assert.equal(program(["start"], own).stderr, "")
    const store = await reader("reader-none")
    await take(store, "on-none", "other", Date.now() + LATER, nothing)
    const [place] = placesOf(join(settings.KTRADER_WORK, "on-none"))
    assert.equal(git(place, "log", "-1", "--format=%s"), "on no branch")
    assert.equal(
      git(place, "branch", "--show-current"),
      `${basename(folder)}-saved-0`
    )
  })

  it("gives a lane back at the first try when its session saved work of its own elsewhere", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/lane-of-a")
    write(folder, { "a1.txt": "a\n" })
    session(ask("Build a", { cwd: folder }) + say("Half", null), "of-a")
    const env = (id) => ({ env: { CLAUDE_CODE_SESSION_ID: id } })
    assert.equal(program(["start"], env("of-a")).stderr, "")
    const store = await reader("reader-own")
    const now = Date.now() + LATER
    await take(store, "of-a", "of-b", now, nothing)
    const [place] = placesOf(join(settings.KTRADER_WORK, "of-a"))
    commit(place, "a")
    git(place, "push", "-q", "origin", "claude/lane-of-a")

    const mine = clone()
    git(mine, "switch", "-q", "-c", "claude/own-of-b")
    write(mine, { "mine.txt": "mine\n" })
    session(ask("Resume", { cwd: mine }) + say("Built a"), "of-b")
    // It is saved after the take, whose time is made up.
    const activeAt = new Date(now + 60_000)
    utimesSync(join(projects, "of-b.jsonl"), activeAt, activeAt)
    assert.equal(program(["start"], env("of-b")).stderr, "")
    const ids = async (time) =>
      (await open(store, time, nothing)).lanes
        .map((l) => l.id)
        .filter((id) => id.startsWith("of-"))
    assert.deepEqual(await ids(now + 60_000), ["of-a"])

    const end = { now: now + 60_000, from: nothing }
    // A second look puts its own part into what the claim has seen.
    for (const looks of [false, true]) {
      if (looks) await take(store, "of-a", "of-b", now + 60_000, nothing)
      await giveBack(store, "of-a", "of-b", "done", "built", end)
      assert.deepEqual(await ids(now + 2 * LATER), ["of-b"])
      if (looks) break
      write(folder, { "a2.txt": "more of a\n" })
      assert.equal(program(["save"], env("of-a")).stderr, "")
      await take(store, "of-a", "of-b", now + 60_000, nothing)
      for (const name of readdirSync(settings.KTRADER_WORK))
        if (name.startsWith("of-a-"))
          rmSync(join(settings.KTRADER_WORK, name), { recursive: true })
    }
  })

  it("writes the brief of a lane that is taken again after its pull request was merged", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/merged-soon")
    write(folder, { "m.txt": "m\n" })
    const head = commit(folder, "m")
    git(folder, "push", "-q", "origin", "claude/merged-soon")
    const one = {
      ...{ number: 9, title: "the old title", branch: "claude/merged-soon" },
      ...{ head, changedAt: 1 },
    }
    const from = async (repo) => ({
      ...(await nothing(repo)),
      pulls: repo === "ktrader" ? [one] : [],
    })
    const store = await reader("reader-merged")
    await take(store, "pull-ktrader-9", "s9", Date.now(), from)
    const lane = join(settings.KTRADER_WORK, "pull-ktrader-9")
    rmSync(lane, { recursive: true })
    await take(store, "pull-ktrader-9", "s9", Date.now(), nothing)
    const brief = readFileSync(join(lane, "BRIEF.md"), "utf8")
    assert.match(brief, /^# pull-ktrader-9: the old title\n/)
  })

  it("checks out the branch of a pull request that somebody takes", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/pull")
    write(folder, { "p.txt": "p\n" })
    const head = commit(folder, "p")
    git(folder, "push", "-q", "origin", "claude/pull")
    const from = async (repo) => ({
      ...(await nothing(repo)),
      pulls:
        repo === "ktrader"
          ? [
              {
                number: 7,
                title: "p",
                branch: "claude/pull",
                head,
                changedAt: 1,
              },
            ]
          : [],
    })
    const store = await reader("reader-9")
    const text = await take(store, "pull-ktrader-7", "s7", Date.now(), from)
    assert.match(text, /branch claude\/pull, as GitHub has it/)
    const lane = join(settings.KTRADER_WORK, "pull-ktrader-7")
    const [place] = placesOf(lane)
    assert.equal(git(place, "rev-parse", "HEAD"), head)
    // Its own commit is no surprise to it, and one of somebody else is.
    write(place, { "q.txt": "q\n" })
    const mine = commit(place, "q")
    git(place, "push", "-q", "origin", "claude/pull")
    const pulls = (sha) => ({
      from: async (repo) => {
        const all = await from(repo)
        return { ...all, pulls: all.pulls.map((p) => ({ ...p, head: sha })) }
      },
    })
    const done = (sha) =>
      giveBack(store, "pull-ktrader-7", "s7", "done", "", pulls(sha))
    await assert.rejects(done("1".repeat(40)), /pull:ktrader:7 changed/)
    await done(mine)
  })

  it("has the history of a repository once for all lanes, and one checkout for each", async () => {
    const branches = ["claude/lane-x", "claude/lane-y"].map((name) => {
      const folder = clone()
      git(folder, "switch", "-q", "-c", name)
      write(folder, { [`${name.at(-1)}.txt`]: "work\n" })
      const changedAt = Date.now() - LATER
      const sha = commit(folder, name)
      return { name, sha, title: name, ahead: 1, changedAt, folder }
    })
    for (const { name, folder } of branches)
      git(folder, "push", "-q", "origin", name)
    const from = async (repo) => ({
      ...(await nothing(repo)),
      branches: repo === "ktrader" ? branches : [],
    })
    const work = settings.KTRADER_WORK
    rmSync(join(work, ".shared"), { recursive: true, force: true })
    const stores = [await reader("reader-10"), await reader("reader-11")]
    const ids = ["branch-ktrader+claude+lane-x", "branch-ktrader+claude+lane-y"]
    // Two at once, and neither finds a shared store.
    await Promise.all(
      ids.map((id, n) => take(stores[n], id, "s10", Date.now(), from))
    )
    assert.deepEqual(readdirSync(join(work, ".shared")), ["ktrader.git"])
    for (const [n, id] of ids.entries()) {
      const folder = join(work, id)
      assert.deepEqual(readdirSync(folder).sort(), [
        ...["BRIEF.md", "ktrader", "lane.json"],
      ])
      const place = join(folder, "ktrader")
      assert.equal(git(place, "status", "--porcelain"), "")
      assert.equal(git(place, "rev-parse", "HEAD"), branches[n].sha)
      assert.equal(git(place, "rev-parse", "@{u}"), branches[n].sha)
      const has = git(place, "for-each-ref", "refs/remotes")
      assert.doesNotMatch(has, /origin\/(?:progress|claims)\//)
      // The commits of main are in the shared store only.
      git(place, "cat-file", "-e", "origin/main")
      git(place, "fsck", "--connectivity-only")
      rmSync(join(place, ".git", "objects", "info", "alternates"))
      assert.throws(() => git(place, "cat-file", "-e", "origin/main"))
    }
    writeFileSync(
      join(work, ids[0], "ktrader", ".git", "objects", "info", "alternates"),
      `${join(work, ".shared", "ktrader.git", "objects")}\n`
    )
    assert.match(
      await giveBack(stores[0], ids[0], "s10", "done", "", { from }),
      /: done\nDelete .*branch-ktrader\+claude\+lane-x now/
    )
  })

  it("does not save the folder of a lane while it is filled", async () => {
    const lane = join(settings.KTRADER_WORK, "filled")
    const folder = join(lane, "ktrader")
    mkdirSync(lane, { recursive: true })
    git(lane, "clone", "-q", `file://${world.hub}/ktrader.git`, folder)
    write(folder, { "half.txt": "half\n" })
    const its = { lane: "filled", session: "fills", whole: false }
    const file = join(lane, "lane.json")
    const env = { CLAUDE_CODE_SESSION_ID: "fills" }
    session(ask("Work", { cwd: folder }), "fills")
    const parts = (at, filler) => {
      writeFileSync(file, JSON.stringify({ ...its, at, filler }))
      const { stdout, stderr } = program(["start"], { env })
      assert.equal(stderr, "")
      return /(\d+) parts/.exec(stdout)[1]
    }
    assert.equal(parts(Date.now(), process.pid), "0")
    assert.equal(parts(Date.now(), 2 ** 22 + 1), "1")
    assert.equal(parts(0, process.pid), "1")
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

  it("saves a new session that has no transcript yet", async () => {
    const input = JSON.stringify({
      ...{ session_id: "new", hook_event_name: "SessionStart" },
      transcript_path: join(projects, "new.jsonl"),
    })
    program(["hook"], { input })
    const entry = join(settings.KTRADER_PROGRESS_HOME, "sessions", "new.json")
    for (let n = 0; !readFileSync(entry, "utf8").includes("savedAt"); n++) {
      assert.ok(n < 300, readFileSync(entry, "utf8"))
      await new Promise((done) => setTimeout(done, 100))
    }
    assert.ok(existsSync(saver))
  })

  it("speaks also when it cannot write down that it spoke", async () => {
    session(ask("Work"), "full")
    const sessions = join(settings.KTRADER_PROGRESS_HOME, "sessions")
    const entry = join(sessions, "full.json")
    const env = { KTRADER_PROGRESS_REMOTE: join(top, "none.git") }
    const hook = (kind) =>
      program(["hook"], {
        env,
        input: JSON.stringify({
          ...{ session_id: "full", hook_event_name: kind },
          transcript_path: join(projects, "full.jsonl"),
        }),
      })
    hook("SessionStart")
    for (let n = 0; !readFileSync(entry, "utf8").includes("problem"); n++) {
      assert.ok(n < 300)
      await new Promise((done) => setTimeout(done, 100))
    }
    const now = JSON.parse(readFileSync(entry, "utf8"))
    writeFileSync(entry, JSON.stringify({ ...now, since: 0 }))
    mkdirSync(join(sessions, "full.told"))
    assert.match(hook("PostToolUse").stdout, /Your work is NOT safe/)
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
