/**
 * What scripts/progress.mjs keeps on this machine, in ~/.ktrader-progress:
 *
 *   saver.json              the process that saves. Its time of change is its heartbeat
 *   saver.log               what went wrong
 *   sessions/<name>.json    one session: its transcript, and how its last save went
 *   sessions/<name>.poke    when the session asked for a save
 *   sessions/<name>.lanes   the lanes that it took
 *   sessions/<name>.told    what it was told already
 *   machine                 the name of this machine, made up once
 *   settled.json            work that a session dropped with `done`: no save holds it again
 *   seen/<clone>.json       commits that GitHub had once, also when their branch is gone there
 *
 * The folders of the lanes that sessions took are below ~/ktrader-work. `lane.json` in each
 * says which lane it is, and whose.
 */
import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** KTRADER_PROGRESS_HOME is for tests. */
export const HOME =
  process.env.KTRADER_PROGRESS_HOME ?? join(homedir(), ".ktrader-progress")
export const PROGRAM = fileURLToPath(
  new URL("../progress.mjs", import.meta.url)
)
/** Where `take` puts the folders of a lane. KTRADER_WORK is for tests. */
export const WORK = process.env.KTRADER_WORK ?? join(homedir(), "ktrader-work")
const SESSIONS = join(HOME, "sessions")
const SETTLED = join(HOME, "settled.json")
const SAVER = join(HOME, "saver.json")
/** A saver without a heartbeat for this long is gone. It beats every 5 seconds. */
const DEAD = 60_000
export const IN_CLOUD = process.env.CLAUDE_CODE_REMOTE === "true"
/** Where the clones of a cloud machine are, and how deep. */
export const CLOUD_ROOTS = [
  ["/home", 5],
  [homedir(), 5],
  [tmpdir(), 7],
]

export const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return null
  }
}
/** In one step, so that nobody reads half a file. */
export const writeJson = (path, value) => {
  writeFileSync(`${path}.${process.pid}`, `${JSON.stringify(value)}\n`)
  renameSync(`${path}.${process.pid}`, path)
}

/** The same for the same value, on every machine. */
export const hash = (value) =>
  createHash("sha1").update(JSON.stringify(value)).digest("hex").slice(0, 12)

/** A cloud session goes on under its old name on a new machine, whose folders are new. */
export function machineId() {
  const path = join(HOME, "machine")
  if (!existsSync(path)) {
    mkdirSync(HOME, { recursive: true, mode: 0o700 })
    writeFileSync(path, randomBytes(4).toString("hex"))
  }
  return readFileSync(path, "utf8")
}

/** The path of a file of a session. */
export const fileOf = (name, kind = "json") => join(SESSIONS, `${name}.${kind}`)
export const registered = () =>
  existsSync(SESSIONS)
    ? readdirSync(SESSIONS)
        .filter((file) => file.endsWith(".json"))
        .map((file) => file.slice(0, -".json".length))
    : []

/** The name of a session, the same on every machine: the one in its address on claude.ai. */
export const nameOf = (id, remote) =>
  remote ? remote.replace(/^cse_/, "session_") : id

/** Tells the saver about a session. */
export function register(id, transcript) {
  mkdirSync(SESSIONS, { recursive: true, mode: 0o700 })
  const name = nameOf(id, process.env.CLAUDE_CODE_REMOTE_SESSION_ID)
  // Written once. After that the file belongs to the saver.
  if (readJson(fileOf(name))?.transcript !== transcript)
    writeJson(fileOf(name), {
      ...{ name, transcript, cloud: IN_CLOUD, since: Date.now() },
    })
  return name
}

/** Asks the saver to save a session soon, or at once. */
export const poke = (name, atOnce = false) =>
  writeJson(fileOf(name, "poke"), { at: Date.now(), atOnce })

export const isSaver = () => readJson(SAVER)?.pid === process.pid
export const beat = () => {
  const now = new Date()
  if (isSaver()) utimesSync(SAVER, now, now)
}
/** Whether a process runs. */
export function lives(pid) {
  try {
    return Boolean(pid) && process.kill(pid, 0)
  } catch (error) {
    return error.code === "EPERM"
  }
}
/** A saver that ends by itself says so, and the next hook starts another one. */
export const endSaver = () => {
  if (isSaver()) rmSync(SAVER)
}
export function saverRuns() {
  const beatAt = statSync(SAVER, { throwIfNoEntry: false })?.mtimeMs ?? 0
  return Date.now() - beatAt < DEAD && lives(readJson(SAVER)?.pid)
}

/** Starts a new saver. An older one sees that it is not the saver any more, and ends. */
export function startSaver() {
  mkdirSync(HOME, { recursive: true, mode: 0o700 })
  const log = openSync(join(HOME, "saver.log"), "a")
  const child = spawn(process.execPath, [PROGRAM, "loop"], {
    ...{ cwd: HOME, detached: true, stdio: ["ignore", log, log] },
  })
  // Written here, so that a second hook of the same second does not start another one.
  writeJson(SAVER, { pid: child.pid })
  child.unref()
  closeSync(log)
}

const LANE = "lane.json"
/**
 * Writes down whose a folder of a lane is. `whole`: all saved work of the lane is in it.
 * `filler` is the process that still puts work there.
 */
export const nameLane = (
  folder,
  lane,
  session,
  { whole = false, filler } = {}
) =>
  writeJson(join(folder, LANE), {
    ...{ lane, session, whole, filler, at: Date.now() },
  })
/** The lane whose folder a clone lies in: { lane, session, whole, filler }, or null. */
export const laneOf = (clone) => readJson(join(dirname(dirname(clone)), LANE))
/** Whether `take` still fills a clone. Until it is done, every file there looks changed. */
export const isFilling = (clone) => {
  const { filler, at } = laneOf(clone) ?? {}
  // A number of a process that was stopped can belong to another one later.
  return lives(filler) && Date.now() - at < 30 * 60_000
}
/** The folders of lanes that a session took on this machine: [{ folder, lane, session }]. */
export const lanesOf = (session) =>
  (existsSync(WORK) ? readdirSync(WORK) : [])
    .map((name) => join(WORK, name))
    .map((folder) => ({ folder, ...readJson(join(folder, LANE)) }))
    .filter((one) => one.session === session)

/** One part of a save in one state. */
const stateOf = (row) => `${row.path ?? row.clone} ${row.commit}`
export const settledRows = () => new Set(readJson(SETTLED) ?? [])
export const isSettled = (row, all = settledRows()) => all.has(stateOf(row))
/** No save holds these parts again until they change. */
export const settle = (rows) =>
  writeJson(SETTLED, [...settledRows(), ...rows.map(stateOf)].slice(-2000))

/** Adds the commits that GitHub has of a clone now, and gives all that it ever had. */
export function seen(clone, tips) {
  const path = join(HOME, "seen", `${hash(clone)}.json`)
  const all = new Set(readJson(path) ?? [])
  const before = all.size
  for (const tip of tips) all.add(tip)
  if (all.size === before) return [...all]
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const kept = [...all].slice(-5000)
  writeJson(path, kept)
  return kept
}
