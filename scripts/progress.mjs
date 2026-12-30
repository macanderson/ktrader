/**
 * Saves the work of every Claude session on ktrader, and shows what is open.
 *
 *   node scripts/progress.mjs start         begin to save this session. First command of every session
 *   node scripts/progress.mjs save          save now
 *   node scripts/progress.mjs check         ends with 1 when the last save is older than 4 minutes
 *   node scripts/progress.mjs list          all open work: what is free, who works on what, what waits for the owner
 *   node scripts/progress.mjs take <lane>   claim a lane, and put its saved work into folders of its own
 *   node scripts/progress.mjs done <lane> "what came out"     give a lane back, finished
 *   node scripts/progress.mjs free <lane> "why"               give a lane back, not finished
 *
 * `start` leaves one background process per machine, the saver. Every 150 seconds it saves
 * each session of this machine to the branch progress/<session> of the private repository
 * ktrader-data (progress/store.mjs): what the owner asked and what the session said
 * (progress/words.mjs), and all work that GitHub does not have (progress/git.mjs). So an
 * account can run out at any second, and a session on another account goes on from there.
 * `hook` is what .claude/settings.json calls: it starts the saver when it is not running.
 *
 * docs/progress.md says how all of it works. Runs on plain Node 22: no install.
 */
import { spawn } from "node:child_process"
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir, hostname, tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { findFolders, git, lookAt } from "./progress/git.mjs"
import { list, open, take } from "./progress/lanes.mjs"
import { Store } from "./progress/store.mjs"
import { Session } from "./progress/words.mjs"

const HOME =
  process.env.KTRADER_PROGRESS_HOME ?? join(homedir(), ".ktrader-progress")
const SESSIONS = join(HOME, "sessions")
const SAVER = join(HOME, "saver.json")
const POKE = join(HOME, "poke")
/** With the 90 seconds that a push may take, two saves are never 4 minutes apart. */
const EVERY = 150_000
const AGAIN = 30_000
const PROMISE = 240_000
const STEP = 2_000
/** A saver without a session that did something for this long ends. */
const IDLE = 6 * 3600_000
const IN_CLOUD = process.env.CLAUDE_CODE_REMOTE === "true"
/** Where the clones of a cloud machine are, and how deep. */
const CLOUD_ROOTS = [
  ["/home", 5],
  [homedir(), 5],
  [tmpdir(), 7],
]
const MARK = "# Written by scripts/progress.mjs of macanderson/ktrader"

/** A problem the reader can act on. Shown without a stack. */
class Problem extends Error {}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return null
  }
}
/** In one step, so that nobody reads half a file. */
const writeJson = (path, value) => {
  writeFileSync(`${path}.${process.pid}`, `${JSON.stringify(value)}\n`)
  renameSync(`${path}.${process.pid}`, path)
}
const changedAt = (path) =>
  statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0

/** The name of a session, the same on every machine: the one in its address on claude.ai. */
export const nameOf = (id, remote) =>
  remote ? remote.replace(/^cse_/, "session_") : id

function transcriptOf(id) {
  const projects = join(
    process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"),
    "projects"
  )
  if (!existsSync(projects)) return null
  for (const project of readdirSync(projects)) {
    const path = join(projects, project, `${id}.jsonl`)
    if (existsSync(path)) return path
  }
  return null
}

/** Tells the saver about a session. */
function register(id, transcript) {
  mkdirSync(SESSIONS, { recursive: true, mode: 0o700 })
  const name = nameOf(id, process.env.CLAUDE_CODE_REMOTE_SESSION_ID)
  const path = join(SESSIONS, `${name}.json`)
  // Written once. After that the file belongs to the saver.
  if (readJson(path)?.transcript !== transcript)
    writeJson(path, { name, transcript, cloud: IN_CLOUD, since: Date.now() })
  return name
}

function thisSession() {
  const id = process.env.CLAUDE_CODE_SESSION_ID
  const transcript = id && transcriptOf(id)
  if (!transcript)
    throw new Problem(
      "No transcript of a Claude session was found. Run this inside a session of Claude Code."
    )
  return register(id, transcript)
}

const saverRuns = () => {
  const saver = readJson(SAVER)
  return Boolean(saver) && Date.now() - saver.beat < 60_000
}

function startSaver() {
  mkdirSync(HOME, { recursive: true, mode: 0o700 })
  const log = openSync(join(HOME, "saver.log"), "a")
  const child = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), "loop"],
    { cwd: HOME, detached: true, stdio: ["ignore", log, log] }
  )
  // Written here, so that a second hook of the same second does not start another one.
  writeJson(SAVER, { pid: child.pid, beat: Date.now() })
  child.unref()
  closeSync(log)
}

/**
 * A cloud session with several repositories runs no hooks of Claude Code, and the saver is
 * gone when its machine was paused. So the next commit in one of its clones starts it again.
 */
async function reviveByCommits() {
  for (const { path } of await findFolders(CLOUD_ROOTS)) {
    const hook = await git(path, [
      ...["rev-parse", "--path-format=absolute"],
      ...["--git-path", "hooks/post-commit"],
    ])
    if (existsSync(hook) && !readFileSync(hook, "utf8").includes(MARK)) continue
    mkdirSync(dirname(hook), { recursive: true })
    writeFileSync(
      hook,
      `#!/bin/sh\n${MARK}\nnode "${fileURLToPath(import.meta.url)}" revive >/dev/null 2>&1 || true\n`,
      { mode: 0o755 }
    )
  }
}

/** What a save holds. `mark` is the same for two saves with nothing new between them. */
async function recordOf(entry, words, now) {
  const { state, activeAt, folders: used, title, text } = words.read(now)
  // A cloud machine belongs to one session, so every folder on it is that session's. On
  // a person's computer only the folders that the session worked in are.
  const roots = entry.cloud ? CLOUD_ROOTS : []
  const problems = []
  const folders = []
  const files = {}
  for (const folder of await findFolders(roots, used)) {
    try {
      const { bundle, ...row } = await lookAt(folder)
      if (bundle) {
        row.bundle = `${folders.length}.bundle`
        files[row.bundle] = bundle
      }
      folders.push(row)
    } catch (error) {
      if (existsSync(folder.path))
        problems.push(`${folder.path}: ${error.message}`)
    }
  }
  const status = {
    version: 1,
    session: entry.name,
    machine: entry.cloud ? "cloud" : hostname(),
    title,
    state,
    activeAt: new Date(activeAt).toISOString(),
    folders,
    problems,
  }
  const mark = JSON.stringify([status, folders.map((row) => row.commit)])
  return { status, text, files, mark }
}

const page = ({ status, text }) => `# ${status.title}

Session ${status.session} on ${status.machine}. State: ${status.state}. Last active ${status.activeAt}, saved ${status.savedAt}.

## Folders

${status.folders
  .map(
    (row) =>
      `- ${row.path}: ${row.repo}, branch ${row.branch ?? "(none)"}, last commit "${row.last}". ${
        row.bundle
          ? `Not on GitHub: ${row.unpushed} commits and ${row.changed} files, in ${row.bundle}.${row.withoutCommits ? " The files only: a commit has a key or is too large." : ""}`
          : "Everything is on GitHub."
      }${row.leftOut.length ? ` Left out: ${row.leftOut.join(", ")}.` : ""}`
  )
  .join("\n")}
${status.problems.map((problem) => `- NOT SAVED: ${problem}\n`).join("")}
${text}
`

/** Saves one session, and returns how it went for its file, which `check` and the hook read. */
async function saveOne(store, entry, words, now) {
  try {
    const record = await recordOf(entry, words, now)
    // Idle: nothing new to save, so what GitHub has is all there is.
    if (record.mark !== entry.mark) {
      record.status.savedAt = new Date(now).toISOString()
      await store.save(
        entry.name,
        {
          "status.json": `${JSON.stringify(record.status, null, 2)}\n`,
          "progress.md": page(record),
          ...record.files,
        },
        `${record.status.state}: ${record.status.title}`
      )
    }
    const { folders, problems } = record.status
    return {
      mark: record.mark,
      savedAt: now,
      problem: problems.join(" ") || null,
      kept: folders.map(({ path, leftOut, bundle }) => ({
        path,
        leftOut,
        bundle,
      })),
    }
  } catch (error) {
    return { problem: error.message }
  }
}

const registered = () =>
  existsSync(SESSIONS)
    ? readdirSync(SESSIONS)
        .filter((name) => name.endsWith(".json"))
        .map((name) => join(SESSIONS, name))
    : []

/** The saver. Ends when another one has taken over, or when no session did anything for long. */
async function loop() {
  const mine = () => readJson(SAVER)?.pid === process.pid
  // `startSaver` writes the file right after the start. When it names another process by
  // then, that one is the saver.
  for (let n = 0; !mine(); n++) {
    if (n > 50) return
    await sleep(100)
  }
  const store = await new Store(HOME, "saves.git").open({ fresh: true })
  const words = new Map()
  let next = 0
  let before = 0
  while (mine()) {
    const now = Date.now()
    writeJson(SAVER, { pid: process.pid, beat: now })
    // A session that ends a turn asks for a save, but not twice in 30 seconds. One that
    // waits for `save` does not have to wait for that.
    const asked = changedAt(POKE) > before
    const atOnce = asked && readFileSync(POKE, "utf8") === "at once"
    if (now >= next || atOnce || (asked && now - before > AGAIN)) {
      before = now
      next = now + EVERY
      const live = registered().filter(
        (path) => now - changedAt(readJson(path)?.transcript ?? "") < IDLE
      )
      if (live.length === 0) return
      for (const path of live) {
        const entry = readJson(path)
        if (words.get(path)?.main.path !== entry.transcript)
          words.set(path, new Session(entry.transcript))
        const result = await saveOne(store, entry, words.get(path), now)
        if (!mine()) return // the new saver has emptied the store in the meantime
        writeJson(path, { ...entry, ...result, triedAt: now })
        if (!result.problem) continue
        next = now + AGAIN
        console.log(
          `${new Date().toISOString()} ${entry.name}: ${result.problem}`
        )
      }
    }
    await sleep(STEP)
  }
}

/** What is wrong with the saves of a session, and what to do. "" when all is well. */
export function trouble(entry, now) {
  if (entry?.savedAt && now - entry.savedAt < PROMISE && !entry.problem)
    return ""
  const since = entry?.savedAt
    ? `The last save was ${Math.round((now - entry.savedAt) / 60_000)} minutes ago.`
    : "Nothing of this session is saved yet."
  const refused = /403|not found|denied|could not read/i.test(entry?.problem)
  return [
    `Your work is NOT safe. ${since}`,
    entry?.problem ? `Reason: ${entry.problem}` : "",
    refused
      ? "This session may not write to macanderson/ktrader-data. Attach that repository now with the tool add_repo (access: push)."
      : "",
    "Then run `node scripts/progress.mjs start` in macanderson/ktrader. Until it works, commit and push after each step.",
  ]
    .filter(Boolean)
    .join(" ")
}

/** Asks the saver to save now, and waits until it did. Only the saver writes saves. */
async function saveNow() {
  const name = thisSession()
  const path = join(SESSIONS, `${name}.json`)
  const start = Date.now()
  if (!saverRuns()) startSaver()
  writeFileSync(POKE, "at once")
  let entry = readJson(path)
  while (!(entry?.triedAt >= start)) {
    if (Date.now() - start > 180_000)
      throw new Problem(
        `The saver did not answer for 3 minutes. Its log: ${join(HOME, "saver.log")}`
      )
    await sleep(250)
    entry = readJson(path)
  }
  if (entry.problem) throw new Problem(trouble(entry, Date.now()))
  const work = entry.kept.filter((row) => row.bundle)
  console.log(
    `Saved: progress/${name} in macanderson/ktrader-data. ${entry.kept.length} folders, ${work.length} with work that GitHub does not have.`
  )
  for (const row of entry.kept)
    for (const file of row.leftOut) console.log(`Left out: ${row.path}/${file}`)
}

/** Called by Claude Code. Never fails and never stops a session: it only speaks. */
async function hook() {
  let input = ""
  for await (const part of process.stdin) input += part
  const {
    session_id: id,
    transcript_path: transcript,
    ...event
  } = JSON.parse(input)
  if (!id || !transcript || process.env.CI) return
  const name = register(id, transcript)
  const runs = saverRuns()
  if (!runs) startSaver()
  const kind = event.hook_event_name
  if (/^(?:Stop|SubagentStop|StopFailure|PreCompact)$/.test(kind))
    writeFileSync(POKE, "")
  if (kind === "SessionStart")
    console.log(
      `This session is saved every ${EVERY / 1000} seconds to progress/${name} in macanderson/ktrader-data.`
    )
  // While saves fail, say so to the agent at most once in 4 minutes.
  if (!runs || (kind !== "UserPromptSubmit" && kind !== "PostToolUse")) return
  const entry = readJson(join(SESSIONS, `${name}.json`))
  const warned = join(SESSIONS, `${name}.warned`)
  const now = Date.now()
  if (now - Math.max(entry.since, changedAt(warned)) < PROMISE) return
  const problem = trouble(entry, now)
  if (!problem) return
  writeFileSync(warned, "")
  console.log(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: kind, additionalContext: problem },
    })
  )
}

async function main([command, ...args]) {
  const lane = () => {
    if (!args[0]) throw new Problem(`Name the lane: ${command} <lane>`)
    return args[0]
  }
  const store = () => new Store(HOME).open()
  if (command === "loop") return loop()
  if (command === "hook") return hook().catch(() => {})
  if (command === "save") return saveNow()
  if (command === "revive") return void (saverRuns() || startSaver())
  if (command === "start") {
    thisSession()
    startSaver()
    if (IN_CLOUD) await reviveByCommits()
    await saveNow()
    console.log(
      `The saver runs and saves every ${EVERY / 1000} seconds. Run this again when the session was paused for long.`
    )
    return
  }
  if (command === "check") {
    const entry = readJson(join(SESSIONS, `${thisSession()}.json`))
    const problem = saverRuns()
      ? trouble(entry, Date.now())
      : "The saver does not run. Run `node scripts/progress.mjs start`."
    if (problem) throw new Problem(problem)
    console.log(
      `Saved ${Math.round((Date.now() - entry.savedAt) / 1000)} seconds ago.`
    )
    return
  }
  if (command === "list")
    return void console.log(
      await list(await open(await store(), Date.now()), args.includes("--json"))
    )
  if (command === "take")
    return void console.log(await take(await store(), lane(), thisSession()))
  if (command === "done" || command === "free") {
    const name = lane()
    const kept = await store()
    await kept.fetch()
    const seen = (await kept.names("claims")).find((c) => c.name === name)
    const claim = {
      session: thisSession(),
      state: command,
      at: new Date().toISOString(),
      text: args.slice(1).join(" "),
    }
    if (!(await kept.claim(name, claim, seen?.commit ?? "")))
      throw new Problem(`Someone else changed the claim of ${name}. Run list.`)
    console.log(`${name}: ${command}`)
    return
  }
  throw new Problem(
    readFileSync(fileURLToPath(import.meta.url), "utf8")
      .split("*/")[0]
      .replace(/^\/\*\*\n|^ \* ?/gm, "")
  )
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error instanceof Problem || basename(process.argv[1]) !== "progress.mjs"
        ? error.message
        : error.stack
    )
    process.exitCode = 1
  })
