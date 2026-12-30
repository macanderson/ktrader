/**
 * What scripts/progress.mjs keeps on this machine, in ~/.ktrader-progress:
 *
 *   saver.json              the process that saves. Its time of change is its heartbeat
 *   saver.log               what went wrong
 *   sessions/<name>.json    one session: its transcript, and how its last save went
 *   sessions/<name>.poke    when the session asked for a save
 *   sessions/<name>.lanes   the lanes that it took
 *   sessions/<name>.told    what it was told already
 */
import { spawn } from "node:child_process"
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

/** KTRADER_PROGRESS_HOME is for tests. */
export const HOME =
  process.env.KTRADER_PROGRESS_HOME ?? join(homedir(), ".ktrader-progress")
export const PROGRAM = fileURLToPath(
  new URL("../progress.mjs", import.meta.url)
)
const SESSIONS = join(HOME, "sessions")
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
export const saverRuns = () =>
  Date.now() - (statSync(SAVER, { throwIfNoEntry: false })?.mtimeMs ?? 0) < DEAD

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
