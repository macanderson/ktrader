/** The background process of scripts/progress.mjs that saves every session of a machine. */
import { existsSync } from "node:fs"
import { hostname } from "node:os"
import { join } from "node:path"

import { lookAt, lookAtRest } from "./folder.mjs"
import { attempt, findFolders } from "./git.mjs"
import * as machine from "./machine.mjs"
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

/** What a save holds. `mark` is the same for two saves with nothing new between them. */
async function recordOf(entry, words, now) {
  const said = words.read(now)
  // A cloud machine belongs to one session, so every folder on it is that session's. On
  // a person's computer only what the session worked in or changed since it began is.
  const roots = entry.cloud ? machine.CLOUD_ROOTS : []
  const since = entry.cloud ? 0 : Math.min(entry.since, said.startedAt)
  const problems = []
  const files = {}
  const keep = ({ bundle, ...row }) => {
    if (!bundle) return row
    const name = `${Object.keys(files).length}.bundle`
    files[name] = bundle
    return { ...row, bundle: name }
  }
  const trying = async (folder, work) => {
    try {
      await work()
    } catch (error) {
      if (existsSync(folder.path))
        problems.push(`${folder.path}: ${error.message}`)
    }
  }
  const folders = []
  const rest = []
  const leftOut = []
  const clones = new Map()
  for (const folder of await findFolders(roots, said.folders)) {
    if (!clones.has(folder.clone)) clones.set(folder.clone, folder)
    await trying(folder, async () => folders.push(keep(await lookAt(folder))))
  }
  for (const folder of clones.values())
    await trying(folder, async () => {
      const found = await lookAtRest(folder, since)
      rest.push(...found.rows.map(keep))
      leftOut.push(...found.leftOut.map((what) => `${folder.repo} ${what}`))
    })
  const status = {
    version: 1,
    session: entry.name,
    machine: entry.cloud ? "cloud" : hostname(),
    title: said.title,
    state: said.state,
    activeAt: new Date(said.activeAt).toISOString(),
    ...{ folders, rest, leftOut, problems },
  }
  const commits = [...folders, ...rest].map((row) => row.commit)
  return {
    ...{ status, text: said.text, files },
    mark: JSON.stringify([status, commits]),
  }
}

const page = ({ status, text }) => `# ${status.title}

Session ${status.session} on ${status.machine}. State: ${status.state}. Last active ${status.activeAt}, saved ${status.savedAt}.

## Folders

${[
  ...status.folders.map((row) =>
    [
      `- ${row.path}: ${row.repo}, branch ${row.branch ?? "(none)"}, last commit "${row.last}".`,
      row.doing ? `In the middle of ${row.doing}.` : "",
      row.bundle
        ? `Not on GitHub: ${row.unpushed} commits and ${row.changed} files, in ${row.bundle}.`
        : "Everything is on GitHub.",
      row.withoutCommits
        ? "The files only: a commit has a secret or is too large."
        : "",
      row.leftOut.length ? `Left out: ${row.leftOut.join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join(" ")
  ),
  ...status.rest.map(
    (row) =>
      `- ${row.clone}: ${row.kind} ${row.name}, which no folder shows. ${row.ahead} commits that GitHub does not have, in ${row.bundle}: "${row.title}".`
  ),
  ...status.leftOut.map((what) => `- NOT SAVED: ${what}`),
  ...status.problems.map((problem) => `- NOT SAVED: ${problem}`),
].join("\n")}

${text}
`

/** Saves one session, and returns how it went for its file, which `check` and the hooks read. */
async function saveOne(store, entry, words, now) {
  try {
    const record = await recordOf(entry, words, now)
    // Idle: nothing new to save, so what GitHub has is all there is.
    if (record.mark !== entry.mark) {
      record.status.savedAt = new Date(now).toISOString()
      await (
        await store.open()
      ).save(
        entry.name,
        {
          "status.json": `${JSON.stringify(record.status, null, 2)}\n`,
          "progress.md": page(record),
          ...record.files,
        },
        `${record.status.state}: ${record.status.title}`
      )
    }
    const { folders, rest, leftOut, problems } = record.status
    // Somebody else can have taken the work of this session, or a lane that it took.
    const lanes = machine.readJson(machine.fileOf(entry.name, "lanes")) ?? []
    const claims = await attempt(
      store.open().then(() => store.claimsOf([entry.name, ...lanes])),
      []
    )
    return {
      mark: record.mark,
      savedAt: now,
      problem: [...problems, ...leftOut].join(" ") || null,
      kept: { folders: folders.length, rest: rest.length },
      work: Object.keys(record.files).length,
      leftOut: folders.flatMap((row) =>
        row.leftOut.map((file) => `${row.path}/${file}`)
      ),
      others: claims.filter(
        ({ session, state }) => session !== entry.name && state !== "free"
      ),
    }
  } catch (error) {
    // Nothing in the store is the only copy, and what is wrong can be in there.
    await store.open({ fresh: true }).catch(() => {})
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
  const sessions = new Map() // name: { words, store, startedAt, running }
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
    const result = await saveOne(own.store, entry, own.words, now)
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
      const path = machine.readJson(machine.fileOf(name))?.transcript
      return path && now - activeAt(path) < IDLE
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
}
