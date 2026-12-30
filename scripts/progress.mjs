/**
 * Saves the work of every Claude session on ktrader, and shows what is open.
 *
 *   node scripts/progress.mjs start         begin to save this session. First command of every session
 *   node scripts/progress.mjs save          save now
 *   node scripts/progress.mjs check         ends with 1 when the last save is older than 4 minutes
 *   node scripts/progress.mjs list          all open work: what is free, who works on what, what waits for the owner
 *   node scripts/progress.mjs take <lane>   claim a lane, and put its saved work into folders of its own
 *   node scripts/progress.mjs done <lane> "what came out"     give a lane back, finished. With
 *                                           --drop also when its folders have work left that
 *                                           nobody needs
 *   node scripts/progress.mjs free <lane> "why"               give a lane back, not finished
 *
 * docs/progress.md says how all of it works. Runs on plain Node 22: no install.
 *
 *   progress/saver.mjs     the background process that saves
 *   progress/record.mjs    what one save holds. words.mjs reads what was asked and said,
 *                          folder.mjs and rest.mjs what GitHub lacks. pack.mjs makes the
 *                          bundles, and keys.mjs says what may not be in them
 *   progress/store.mjs     saves and claims on GitHub
 *   progress/lanes.mjs     all open work as lanes. facts.mjs reads it, list.mjs shows it
 *   progress/take.mjs      takes a lane and gives it back. restore.mjs unpacks its work into
 *                          the clones of clones.mjs
 *   progress/machine.mjs   the files on this machine. git.mjs runs git and finds the clones
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"

import { Problem, findFolders, git } from "./progress/git.mjs"
import { list, open } from "./progress/list.mjs"
import * as machine from "./progress/machine.mjs"
import { EVERY, loop } from "./progress/saver.mjs"
import { Store } from "./progress/store.mjs"
import { giveBack, take } from "./progress/take.mjs"

/** The owner's rule: no work is older than this on GitHub. */
const PROMISE = 240_000
const MARK = "# Written by scripts/progress.mjs of macanderson/ktrader"

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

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

function thisSession() {
  const id = process.env.CLAUDE_CODE_SESSION_ID
  const transcript = id && transcriptOf(id)
  if (!transcript)
    throw new Problem(
      "No transcript of a Claude session was found. Run this inside a session of Claude Code."
    )
  return machine.register(id, transcript)
}

/**
 * A cloud session with several repositories runs no hooks of Claude Code, and the saver is
 * gone when its machine was paused. So the next commit in one of its clones starts it again,
 * and says when saves fail.
 */
async function reviveByCommits() {
  const places = await findFolders({ roots: machine.CLOUD_ROOTS })
  for (const { path, clone } of places) {
    const hook = await git(path, [
      ...["rev-parse", "--path-format=absolute"],
      ...["--git-path", "hooks/post-commit"],
    ])
    // Not into a folder of hooks that the project itself keeps.
    if (!hook.startsWith(join(clone, "/"))) continue
    if (existsSync(hook) && !readFileSync(hook, "utf8").includes(MARK)) continue
    mkdirSync(dirname(hook), { recursive: true })
    writeFileSync(
      hook,
      `#!/bin/sh\n${MARK}\nnode "${machine.PROGRAM}" revive 2>/dev/null || true\n`,
      { mode: 0o755 }
    )
  }
}

/** What is wrong with the saves of a session, and what to do. "" when all is well. */
export function trouble(entry, now) {
  if (entry?.savedAt && now - entry.savedAt < PROMISE && !entry.problem)
    return ""
  const since = entry?.savedAt
    ? `The last save was ${Math.round((now - entry.savedAt) / 60_000)} minutes ago.`
    : "Nothing of this session is saved yet."
  const refused =
    /\b403\b|repository .{0,80}not found|denied|could not read Username|Authentication failed/i.test(
      entry?.problem
    )
  return [
    `Your work is NOT safe. ${since}`,
    entry?.problem ? `Reason: ${entry.problem}` : "",
    refused
      ? "This session may not write to macanderson/ktrader-data. Attach that repository now with the tool add_repo (access: push)."
      : "",
    "Then run `node scripts/progress.mjs start` in macanderson/ktrader. Until it works, commit after each step and push it, but nothing with a key in it.",
  ]
    .filter(Boolean)
    .join(" ")
}

/**
 * What a session has to hear now: { text, heard }. That its saves fail, at most once in 4
 * minutes. Once each: what is too large for them, that somebody else goes on with its work,
 * and that it has work from another machine. `trusted`: the saver has run until now.
 * Call `heard` after the text is out: with a full disk it fails.
 */
function news(name, trusted) {
  const entry = machine.readJson(machine.fileOf(name))
  const file = machine.fileOf(name, "told")
  const told = {
    ...{ warnedAt: 0, claims: [], lacks: [], before: [] },
    ...machine.readJson(file),
  }
  const now = Date.now()
  const words = []
  if (trusted && now - Math.max(entry.since, told.warnedAt) >= PROMISE) {
    const problem = trouble(entry, now)
    if (problem) {
      words.push(problem)
      told.warnedAt = now
    }
  }
  const once = (kind, key, text) => {
    if (told[kind].includes(key)) return
    words.push(text)
    told[kind].push(key)
  }
  // Not for ever: a program that writes one large file after the other would fill the context.
  const lacks = (entry.lacks ?? []).filter((what) => !told.lacks.includes(what))
  if (lacks.length && told.lacks.length < 40) {
    words.push(
      `No save has this: ${lacks.join(", ")}. Keep what you need of it somewhere else.`
    )
    told.lacks.push(...lacks)
  }
  if (entry.before)
    once(
      ...["before", entry.before],
      `This session was on another machine before. What it had there and GitHub lacks is the lane ${entry.before}. Get it with \`node scripts/progress.mjs take ${entry.before}\`.`
    )
  for (const { lane, commit, session, state, at } of entry.others ?? [])
    once(
      ...["claims", commit],
      `${session} ${state === "done" ? "finished" : "took over"} ${lane === name ? "the work of this session" : `the lane ${lane}`} at ${at}. Do not go on with it, and push to none of its branches. What is open now: \`node scripts/progress.mjs list\`.`
    )
  const heard = () => words.length && machine.writeJson(file, told)
  return { text: words.join(" "), heard }
}

/** Asks the saver to save now, and waits until it did. Only the saver writes saves. */
async function saveNow() {
  const name = thisSession()
  const read = () => machine.readJson(machine.fileOf(name))
  const start = Date.now()
  if (!machine.saverRuns()) machine.startSaver()
  machine.poke(name, true)
  let entry = read()
  while (!(entry?.triedAt >= start)) {
    if (Date.now() - start > 180_000)
      throw new Problem(
        `The saver did not answer for 3 minutes. Its log: ${join(machine.HOME, "saver.log")}`
      )
    await sleep(250)
    entry = read()
  }
  if (entry.problem) throw new Problem(trouble(entry, Date.now()))
  console.log(
    `Saved: progress/${name} in macanderson/ktrader-data. ${entry.kept.folders} folders, ${entry.work} parts with work that GitHub does not have.`
  )
  for (const what of entry.leftOut) console.log(`Left out: ${what}`)
  const { text, heard } = news(name, false)
  if (text) console.log(text)
  heard()
}

/** Starts a saver when none runs. False when that was needed: then no save can be late yet. */
function reviveSaver() {
  if (machine.saverRuns()) return true
  try {
    machine.startSaver()
    return false
  } catch {
    // A full disk, for one. The session has to hear that it is not saved.
    return true
  }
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
  const name = machine.register(id, transcript)
  const trusted = reviveSaver()
  const kind = event.hook_event_name
  if (/^(?:Stop|SubagentStop|StopFailure|PreCompact)$/.test(kind))
    machine.poke(name)
  if (kind === "SessionStart")
    console.log(
      `This session is saved every ${EVERY / 1000} seconds to progress/${name} in macanderson/ktrader-data.`
    )
  if (kind !== "UserPromptSubmit" && kind !== "PostToolUse") return
  const { text, heard } = news(name, trusted)
  if (text)
    console.log(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: kind, additionalContext: text },
      })
    )
  heard()
}

/** Called by a commit in the cloud, where the machine has one session. */
function revive() {
  const trusted = reviveSaver()
  for (const name of machine.registered()) {
    const { text, heard } = news(name, trusted)
    if (text) console.log(text)
    heard()
  }
}

/** Which claims the saver has to watch for a session. */
const watch = (name, change) => {
  const file = machine.fileOf(name, "lanes")
  machine.writeJson(file, change(machine.readJson(file) ?? []))
}

async function main([command, ...args]) {
  const lane = () => {
    if (!args[0]) throw new Problem(`Name the lane: ${command} <lane>`)
    return args[0]
  }
  const store = () => new Store(machine.HOME).open()
  if (command === "loop") return loop()
  if (command === "hook") return hook().catch(() => {})
  if (command === "save") return saveNow()
  if (command === "revive") return revive()
  if (command === "start") {
    thisSession()
    machine.startSaver()
    if (machine.IN_CLOUD) await reviveByCommits()
    await saveNow()
    console.log(
      `The saver runs and saves every ${EVERY / 1000} seconds. Run this again when the session was paused for long.`
    )
    return
  }
  if (command === "check") {
    const entry = machine.readJson(machine.fileOf(thisSession()))
    const problem = machine.saverRuns()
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
      list(await open(await store(), Date.now()), args.includes("--json"))
    )
  if (command === "take") {
    const [id, name] = [lane(), thisSession()]
    // The claim holds for as long as this session is seen to work.
    if (!machine.saverRuns()) machine.startSaver()
    const text = await take(await store(), id, name)
    watch(name, (all) => [...new Set([...all, id])])
    if (machine.IN_CLOUD) await reviveByCommits()
    return void console.log(text)
  }
  if (command === "done" || command === "free") {
    const drop = args.includes("--drop")
    const text = args.slice(1).filter((word) => word !== "--drop")
    const [id, name] = [lane(), thisSession()]
    const words = text.join(" ")
    const said = await giveBack(
      ...[await store(), id, name, command, words, { drop }]
    )
    watch(name, (all) => all.filter((one) => one !== id))
    return void console.log(said)
  }
  throw new Problem(
    readFileSync(machine.PROGRAM, "utf8")
      .split("*/")[0]
      .replace(/^\/\*\*\n|^ \* ?/gm, "")
  )
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(machine.PROGRAM)
)
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error instanceof Problem || basename(process.argv[1]) !== "progress.mjs"
        ? error.message
        : error.stack
    )
    process.exitCode = 1
  })
