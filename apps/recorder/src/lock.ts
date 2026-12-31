/**
 * Makes sure that two recorders never write the same files. The lock is a
 * folder, because making one either works or fails as a whole. Its owner
 * touches it every few seconds. A lock nobody has touched for a while belonged
 * to a process that died, and is taken over.
 */
import { randomUUID } from "node:crypto"
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { hostname } from "node:os"
import { join } from "node:path"

import { SECOND } from "./format"

/** The owner touches the lock this often. */
export const BEAT_EVERY = 5 * SECOND
/** Untouched for this long, the lock is free. */
export const STALE_AFTER = 15 * SECOND

/** Another recorder holds the lock. */
export class LockError extends Error {
  override readonly name = "LockError"
}

interface Owner {
  token: string
  pid: number
  host: string
  startedTs: number
}

export interface Lock {
  /** Shows that the owner is alive. False when the lock is no longer ours: stop writing at once. */
  beat(now: number): boolean
  release(): void
}

const codeOf = (error: unknown): unknown =>
  error instanceof Error && "code" in error ? error.code : null

function readOwner(folder: string): Owner | null {
  try {
    return JSON.parse(readFileSync(join(folder, "owner.json"), "utf8")) as Owner
  } catch {
    return null
  }
}

/** Whether the process that made the lock is certainly gone. */
function isDead(owner: Owner | null, folder: string, now: number): boolean {
  let touchedTs: number
  try {
    touchedTs = statSync(join(folder, "owner.json")).mtimeMs
  } catch {
    // A lock without an owner is half made or half removed. Its folder says how old it is.
    try {
      touchedTs = statSync(folder).mtimeMs
    } catch {
      return true
    }
  }
  // Far ahead of now: the clock was wrong back then, and a living owner stops when it is set right.
  if (Math.abs(now - touchedTs) > STALE_AFTER) return true
  // In a container every process has the same number, so there only the age of the lock counts.
  if (!owner || owner.host !== hostname() || owner.pid === process.pid)
    return false
  try {
    process.kill(owner.pid, 0)
    return false
  } catch (error) {
    return codeOf(error) === "ESRCH"
  }
}

/** Takes the lock in `dir`. Throws a `LockError` when a living recorder holds it. */
export function takeLock(dir: string, now: number): Lock {
  const folder = join(dir, "lock")
  const mine: Owner = {
    token: randomUUID(),
    pid: process.pid,
    host: hostname(),
    startedTs: now,
  }
  for (let attempt = 0; ; attempt++) {
    try {
      mkdirSync(folder)
      break
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error
    }
    const owner = readOwner(folder)
    if (attempt >= 3 || !isDead(owner, folder, now))
      throw new LockError(
        `Another recorder is already writing to ${dir}${owner ? ` (process ${owner.pid} on ${owner.host})` : ""}. Stop it first, or give this one its own RECORDER_DATA_DIR.`
      )
    try {
      const aside = `${folder}.${mine.token}.old`
      renameSync(folder, aside)
      // Another process can have taken over since the owner was read. Then this is its
      // living lock: it goes back, and the next round finds it alive.
      if (readOwner(aside)?.token === owner?.token)
        rmSync(aside, { recursive: true, force: true })
      else renameSync(aside, folder)
    } catch (error) {
      if (codeOf(error) !== "ENOENT") throw error
    }
  }
  const file = join(folder, "owner.json")
  writeFileSync(file, JSON.stringify(mine))
  // Stamped by the same clock that later judges its age.
  utimesSync(file, now / SECOND, now / SECOND)

  return {
    beat(at) {
      if (readOwner(folder)?.token !== mine.token) return false
      const seconds = at / SECOND
      utimesSync(file, seconds, seconds)
      return true
    },
    release() {
      if (readOwner(folder)?.token === mine.token)
        rmSync(folder, { recursive: true, force: true })
    },
  }
}
