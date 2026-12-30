/** scripts/progress.mjs: what a save holds, who gets a lane, and what comes back out of a save. */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

const PROGRAM = fileURLToPath(
  new URL("../../scripts/progress.mjs", import.meta.url)
)
const top = mkdtempSync(join(tmpdir(), "progress-"))
const hub = join(top, "macanderson")
const home = join(top, "home")
const SESSION = "11111111-2222-4333-8444-555555555555"
const settings = {
  ...process.env,
  CI: "",
  HOME: home,
  CLAUDE_CONFIG_DIR: join(home, ".claude"),
  CLAUDE_CODE_SESSION_ID: SESSION,
  CLAUDE_CODE_REMOTE: "",
  CLAUDE_CODE_REMOTE_SESSION_ID: "",
  KTRADER_PROGRESS_HOME: join(home, "state"),
  KTRADER_PROGRESS_REMOTE: join(hub, "ktrader-data.git"),
  KTRADER_CLONES: hub,
  KTRADER_WORK: join(top, "lanes"),
  GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
}
Object.assign(process.env, {
  KTRADER_PROGRESS_REMOTE: settings.KTRADER_PROGRESS_REMOTE,
  KTRADER_CLONES: settings.KTRADER_CLONES,
  KTRADER_WORK: settings.KTRADER_WORK,
})
const { lookAt, findFolders } = await import("../../scripts/progress/git.mjs")
const { checksOf, lanesOf, list, open, take } =
  await import("../../scripts/progress/lanes.mjs")
const { Store } = await import("../../scripts/progress/store.mjs")
const { Session, Transcript, withoutKeys } =
  await import("../../scripts/progress/words.mjs")
const { trouble } = await import("../../scripts/progress.mjs")

/** Not a key: it only has the form of one. In two parts, so that no scan finds it here. */
const KEY = `ghp_${"a1B2".repeat(9)}`

const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: settings,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
const write = (folder, files) => {
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(folder, name), text)
}
const commit = (folder, message) => {
  git(folder, "add", "-A")
  git(folder, "commit", "-q", "-m", message)
  return git(folder, "rev-parse", "HEAD")
}
let count = 0
/** A new clone of the made-up macanderson/ktrader. */
function clone(...options) {
  const folder = join(top, `clone-${count++}`)
  git(top, "clone", "-q", ...options, `file://${hub}/ktrader.git`, folder)
  return folder
}

before(() => {
  mkdirSync(home, { recursive: true })
  writeFileSync(
    settings.GIT_CONFIG_GLOBAL,
    '[user]\nname = agent\nemail = agent@example.com\n[init]\ndefaultBranch = main\n[protocol "file"]\nallow = always\n'
  )
  for (const repo of ["ktrader", "ktrader-data"]) {
    const bare = join(hub, `${repo}.git`)
    mkdirSync(bare, { recursive: true })
    git(bare, "init", "-q", "--bare")
    git(bare, "config", "uploadpack.allowAnySHA1InWant", "true")
    const first = join(top, `first-${repo}`)
    git(top, "clone", "-q", bare, first)
    mkdirSync(join(first, "notes"))
    write(first, {
      "a.txt": "one\n",
      "gone.txt": "here\n",
      "made-up.txt": `${KEY}\n`,
      "notes/a.md": "# a\nStatus: working - a\nBranch: x\n",
      ".gitignore": "ignored/\n",
    })
    commit(first, "first")
    write(first, { "a.txt": "one\ntwo\n" })
    commit(first, "second")
    git(first, "push", "-q", "origin", "main", "main:handoff")
  }
})
after(() => {
  // The saver of these tests ends when its file is gone.
  rmSync(join(settings.KTRADER_PROGRESS_HOME, "saver.json"), { force: true })
  rmSync(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

/** Reads a bundle the way a stranger does, and gives the files of its commit. */
function unpack(row) {
  const reader = clone()
  for (const sha of row.needs)
    git(reader, "update-ref", `refs/needs/${sha}`, sha)
  writeFileSync(join(reader, "in.bundle"), row.bundle)
  git(reader, "fetch", "-q", "in.bundle", "refs/heads/save:refs/heads/save")
  return {
    files: git(reader, "ls-tree", "-r", "--name-only", "save").split("\n"),
    read: (name) => git(reader, "show", `save:${name}`),
    subjects: git(reader, "log", "--format=%s", "origin/main..save").split(
      "\n"
    ),
  }
}

describe("the work of a folder", () => {
  it("has unpushed commits, changed, new and deleted files, and changes nothing in the folder", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/work")
    write(folder, { "b.txt": "pushed nowhere\n" })
    commit(folder, "a commit that is not pushed")
    write(folder, { "a.txt": "changed\n", "new.txt": "new\n" })
    write(folder, { "staged.txt": "staged\n" })
    git(folder, "add", "staged.txt")
    rmSync(join(folder, "gone.txt"))
    const before = git(folder, "status", "--porcelain")
    const objects = git(folder, "count-objects")

    const row = await lookAt({ path: folder, repo: "ktrader" })
    assert.equal(row.branch, "claude/work")
    assert.equal(row.unpushed, 1)
    assert.equal(row.changed, 4)
    const saved = unpack(row)
    assert.deepEqual(saved.subjects, [
      `Unsaved files of ${folder}`,
      "a commit that is not pushed",
    ])
    assert.equal(saved.read("a.txt"), "changed")
    assert.equal(saved.read("new.txt"), "new")
    assert.equal(saved.read("staged.txt"), "staged")
    assert.equal(saved.read("b.txt"), "pushed nowhere")
    assert.ok(!saved.files.includes("gone.txt"))

    assert.equal(git(folder, "status", "--porcelain"), before)
    assert.equal(git(folder, "count-objects"), objects)
    const again = await lookAt({ path: folder, repo: "ktrader" })
    assert.ok(again.bundle.equals(row.bundle), "the same work, other bytes")
  })

  it("is nothing when GitHub has everything", async () => {
    const row = await lookAt({ path: clone(), repo: "ktrader" })
    assert.equal(row.bundle, null)
  })

  it("leaves out keys and what is too large, and says so", async () => {
    const folder = clone()
    mkdirSync(join(folder, "ignored"))
    write(folder, {
      "with-key.txt": `token = ${KEY.replace("a", "z")}\n`,
      "made-up.txt": `${KEY}\nand more\n`,
      ".env.local": "SECRET=1\n",
      "large.bin": Buffer.alloc(10_000_001, 7),
      "ignored/x.txt": "x\n",
      "fine.txt": "fine\n",
    })
    const row = await lookAt({ path: folder, repo: "ktrader" })
    const saved = unpack(row)
    for (const name of [
      "with-key.txt",
      ".env.local",
      "large.bin",
      "ignored/x.txt",
    ])
      assert.ok(!saved.files.includes(name), name)
    assert.match(saved.read("made-up.txt"), /and more/)
    assert.equal(saved.read("fine.txt"), "fine")
    assert.deepEqual(row.leftOut.sort(), [
      "large.bin (too large)",
      "with-key.txt (has a key in it)",
    ])
  })

  it("goes without the commits when one of them has a key in it", async () => {
    const folder = clone()
    write(folder, { "c.txt": `${KEY.replace("a", "z")}\n`, "d.txt": "work\n" })
    commit(folder, "with a key")
    write(folder, { "c.txt": "clean again\n" })
    const row = await lookAt({ path: folder, repo: "ktrader" })
    assert.equal(row.withoutCommits, true)
    const saved = unpack(row)
    assert.equal(saved.subjects.length, 1)
    assert.equal(saved.read("c.txt"), "clean again")
    assert.equal(saved.read("d.txt"), "work")
    assert.ok(!row.bundle.includes(KEY.replace("a", "z")))
  })

  it("comes out of a clone that is cut off, also when no branch leads to its commits", async () => {
    const folder = clone("--depth", "1")
    git(folder, "update-ref", "-d", "refs/remotes/origin/main")
    git(folder, "remote", "set-head", "origin", "--delete")
    write(folder, { "new.txt": "new\n" })
    const row = await lookAt({ path: folder, repo: "ktrader" })
    assert.equal(row.unpushed, 0)
    assert.deepEqual(row.needs, [row.head])
    assert.equal(unpack(row).read("new.txt"), "new")
  })

  it("comes out of a merge that stopped at a conflict", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "other")
    write(folder, { "a.txt": "theirs\n" })
    commit(folder, "theirs")
    git(folder, "switch", "-q", "main")
    write(folder, { "a.txt": "ours\n" })
    commit(folder, "ours")
    assert.throws(() => git(folder, "merge", "other"))
    const row = await lookAt({ path: folder, repo: "ktrader" })
    assert.match(unpack(row).read("a.txt"), /<<<<<<<[\s\S]*ours[\s\S]*theirs/)
  })

  it("is looked for in every clone and worktree of ktrader, and nowhere else", async () => {
    const below = join(top, "find")
    mkdirSync(below)
    git(below, "clone", "-q", join(hub, "ktrader.git"), "one")
    git(join(below, "one"), "worktree", "add", "-q", join(top, "elsewhere"))
    git(below, "init", "-q", "stranger")
    const found = await findFolders([[below, 3]])
    assert.deepEqual(
      found.map(({ path, repo }) => [path.split("/").at(-1), repo]),
      [
        ["elsewhere", "ktrader"],
        ["one", "ktrader"],
      ]
    )
  })
})

const line = (entry) => `${JSON.stringify(entry)}\n`
const ask = (text, more = {}) =>
  line({
    type: "user",
    timestamp: "2026-12-30T06:00:00Z",
    message: { content: text },
    ...more,
  })
const say = (text, stop = "end_turn", more = {}) =>
  line({
    type: "assistant",
    message: { content: [{ type: "text", text }], stop_reason: stop },
    ...more,
  })

describe("the words of a session", () => {
  it("are those of the owner and of the agent, without results of tools and without keys", () => {
    const path = join(top, "words.jsonl")
    writeFileSync(
      path,
      ask("Build it") +
        ask("harness text", { isMeta: true }) +
        ask("<task-notification>done</task-notification>") +
        ask([{ type: "tool_result", content: "SECRET RESULT" }]) +
        ask("a summary", { isCompactSummary: true }) +
        say("I build it", "tool_use") +
        "{ not json\n"
    )
    const session = new Session(path)
    const first = session.read(Date.now())
    assert.equal(first.title, "Build it")
    assert.equal(first.state, "working")
    assert.match(first.text, /I build it[\s\S]*a summary/)
    assert.doesNotMatch(
      first.text,
      /SECRET RESULT|harness text|task-notification/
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

const NOW = Date.parse("2026-12-30T12:00:00Z")
const minutes = (n) => new Date(NOW - n * 60_000).toISOString()
const save = (session, fields) => ({
  session,
  title: "a task",
  state: "working",
  activeAt: minutes(60),
  folders: [],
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
            },
          ],
          saves: [save("s2", { state: "waiting", activeAt: minutes(ago) })],
        }),
        NOW
      )
    assert.match(at(3)[0].busy, /s2 took it/)
    assert.equal(at(30)[0].busy, null)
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
      ["after-ktrader-claude-a", false],
      ["leftovers", false],
    ])
    assert.equal(lanes[1].notes.length, 2)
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

describe("the program", () => {
  const nothing = (repo) =>
    Promise.resolve({ repo, pulls: [], merged: [], branches: [], issues: [] })
  const program = (...args) =>
    spawnSync(process.execPath, [PROGRAM, ...args], {
      encoding: "utf8",
      env: settings,
      cwd: top,
      input: args[0] === "hook" ? args[1] : "",
    })
  const transcript = join(home, ".claude", "projects", "p", `${SESSION}.jsonl`)

  it("saves a session, and one other session gets all of it back", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/work")
    write(folder, { "b.txt": "b\n" })
    commit(folder, "not pushed")
    write(folder, { "a.txt": "not committed\n", "new.txt": "new\n" })
    mkdirSync(join(home, ".claude", "projects", "p"), { recursive: true })
    writeFileSync(
      transcript,
      ask("Build the thing", { cwd: folder }) +
        say("Half of it is there", "tool_use")
    )

    const started = program("start")
    assert.equal(started.stderr, "")
    assert.match(started.stdout, /Saved: progress\/11111111/)
    assert.match(started.stdout, /1 with work that GitHub does not have/)
    assert.equal(program("check").status, 0)

    const store = await new Store(join(top, "reader")).open()
    const later = Date.now() + 30 * 60_000
    const state = await open(store, later, nothing)
    const page = list(state)
    assert.match(
      page,
      new RegExp(`\\*\\*${SESSION}\\*\\* \\(session\\): Build the thing`)
    )
    assert.equal(JSON.parse(list(state, true)).free[0].id, SESSION)

    const other = await new Store(join(top, "reader-2")).open()
    const answers = await Promise.allSettled([
      take(store, SESSION, "s2", later, nothing),
      take(other, SESSION, "s3", later, nothing),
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
    const place = join(
      lane,
      readdirSync(lane).find((name) => /^ktrader-\d/.test(name))
    )
    assert.equal(git(place, "branch", "--show-current"), "claude/work")
    assert.equal(git(place, "log", "-1", "--format=%s"), "not pushed")
    assert.equal(readFileSync(join(place, "a.txt"), "utf8"), "not committed\n")
    assert.match(git(place, "status", "--porcelain"), /M a\.txt\n\?\? new\.txt/)

    // The winner asks again: its folder stays as it is, with what it did since.
    writeFileSync(join(place, "since.txt"), "since\n")
    const winner = answers[0].status === "fulfilled" ? "s2" : "s3"
    assert.match(
      await take(store, SESSION, winner, later, nothing),
      /yours already/
    )
    assert.ok(existsSync(join(place, "since.txt")))
    // Somebody else, after the winner was quiet for long, gets a folder of their own.
    await take(store, SESSION, "s4", later + 60 * 60_000, nothing)
    assert.ok(existsSync(join(place, "since.txt")))
    assert.ok(existsSync(join(`${lane}-2`, "BRIEF.md")))
  })

  it("starts from a hook of Claude Code, and never stops the session", () => {
    rmSync(join(settings.KTRADER_PROGRESS_HOME, "saver.json"))
    const input = JSON.stringify({
      session_id: SESSION,
      transcript_path: transcript,
      hook_event_name: "SessionStart",
    })
    const hook = program("hook", input)
    assert.equal(hook.status, 0)
    assert.match(hook.stdout, /saved every 150 seconds to progress\/11111111/)
    assert.ok(existsSync(join(settings.KTRADER_PROGRESS_HOME, "saver.json")))
    assert.equal(program("hook", "not json").status, 0)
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
