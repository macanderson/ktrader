/** The background process of scripts/progress.mjs that saves every session of a machine. */
import { join } from "node:path"

import { attempt } from "./git.mjs"
import * as machine from "./machine.mjs"
import { lackingIn, pageOf, recordOf } from "./record.mjs"
import { Store } from "./store.mjs"
import { Session, activeAt } from "./words.mjs"

/** From the start of one save to the start of the next one of the same session. */
export const EVERY = 150_000
/** The same after one that failed, or when the session asks for one. */
const AGAIN = 30_000
const STEP = 1_000
/** Sessions that are saved at the same time. */
const AT_ONCE = 4
/** A saver without a session that did something for this long ends. */
const IDLE = 6 * 3600_000

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** The save before, and what of it must not be lost. Read once, then kept in `own`. */
async function lastOf(store, entry, own) {
  if (own.last === undefined) {
    own.last = await store.last(entry.name)
    const { status } = own.last ?? {}
    if (status?.machineId && status.machineId !== machine.machineId()) {
      if ([...status.folders, ...status.rest].some((row) => row.bundle))
        own.before = await store.setAside(own.last)
      own.last = null
    }
  }
  return own.last
}

/** Saves one session, and returns how it went for its file, which `check` and the hooks read. */
async function saveOne(store, entry, own, now) {
  try {
    await store.open()
    const last = await lastOf(store, entry, own)
    const record = await recordOf(entry, own.words, now, last)
    const { status, files, mark } = record
    // Idle: nothing new to save, so what GitHub has is all there is.
    if (mark !== entry.mark || !last) {
      status.savedAt = new Date(now).toISOString()
      const commit = await store.save(
        entry.name,
        {
          "status.json": `${JSON.stringify(status, null, 2)}\n`,
          "progress.md": pageOf(record),
          ...files,
        },
        `${status.state}: ${status.title}`
      )
      own.last = { commit, status, file: (name) => store.file(commit, name) }
    }
    // Somebody else can have taken the work of this session, or a lane that it took.
    const lanes = machine.readJson(machine.fileOf(entry.name, "lanes")) ?? []
    const claims = await attempt(store.claimsOf([entry.name, ...lanes]), [])
    return {
      mark,
      savedAt: now,
      problem: status.problems.join(" ") || null,
      kept: { folders: status.folders.length, rest: status.rest.length },
      work: Object.keys(files).length,
      leftOut: status.folders.flatMap((row) =>
        row.leftOut.map((file) => join(row.path, file))
      ),
      lacks: lackingIn(status),
      ...(own.before ? { before: own.before } : {}),
      others: claims.filter(
        ({ session, state }) => session !== entry.name && state !== "free"
      ),
    }
  } catch (error) {
    // Nothing in the store is the only copy, and what is wrong can be in there.
    await store.open({ fresh: true }).catch(() => {})
    own.last = undefined
    return { problem: error.message }
  }
}

/** Runs until another saver has taken over, or until no session did anything for long. */
export async function loop() {
  // `startSaver` writes the file right after the start. When it names another process by
  // then, that one is the saver.
  for (let n = 0; !machine.isSaver(); n++) {
    if (n > 50) return
    await sleep(100)
  }
  // Apart from the saves, because one of them can take longer than a saver may be silent.
  const heart = setInterval(machine.beat, 5_000)
  // name: { words, store, last, before, startedAt, running }
  const sessions = new Map()
  const save = async (name, own) => {
    const entry = machine.readJson(machine.fileOf(name))
    const now = Date.now()
    own.startedAt = now
    if (own.words?.main.path !== entry.transcript)
      own.words = new Session(entry.transcript)
    if (!own.store) {
      own.store = new Store(machine.HOME, join("saves", `${name}.git`))
      await own.store.open({ fresh: true })
    }
    const result = await saveOne(own.store, entry, own, now)
    if (!machine.isSaver()) return // the new one has emptied the store in the meantime
    machine.writeJson(machine.fileOf(name), {
      ...{ ...machine.readJson(machine.fileOf(name)), ...result },
      triedAt: now,
    })
    own.failed = Boolean(result.problem)
    if (own.failed)
      console.log(`${new Date().toISOString()} ${name}: ${result.problem}`)
  }
  while (machine.isSaver()) {
    const now = Date.now()
    const live = machine.registered().filter((name) => {
      // A new session has a hook before it has a transcript.
      const { transcript, since } = machine.readJson(machine.fileOf(name)) ?? {}
      return transcript && now - Math.max(since, activeAt(transcript)) < IDLE
    })
    if (live.length === 0) break
    for (const name of live)
      if (!sessions.has(name)) sessions.set(name, { startedAt: 0 })
    // Who waits longest comes first, so that no session is left out when there are many.
    const waiting = live
      .map((name) => [name, sessions.get(name)])
      .filter(([name, own]) => {
        const asked = machine.readJson(machine.fileOf(name, "poke"))
        const wants = asked?.at >= own.startedAt
        const wait = own.failed || wants ? AGAIN : EVERY
        return (
          !own.running &&
          (now - own.startedAt >= wait || (wants && asked.atOnce))
        )
      })
      .sort(([, a], [, b]) => a.startedAt - b.startedAt)
    const running = [...sessions.values()].filter((own) => own.running).length
    for (const [name, own] of waiting.slice(0, AT_ONCE - running)) {
      own.running = save(name, own)
        .catch((error) => console.log(`${name}: ${error.stack}`))
        .finally(() => (own.running = null))
    }
    await sleep(STEP)
  }
  clearInterval(heart)
  await Promise.all([...sessions.values()].map((own) => own.running))
  machine.endSaver()
}
