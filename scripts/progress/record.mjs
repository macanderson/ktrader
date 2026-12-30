/** What one save of a session holds, for saver.mjs. */
import { existsSync } from "node:fs"
import { hostname } from "node:os"
import { join } from "node:path"

import { changedSince, lookAt } from "./folder.mjs"
import { attempt, findFolders, git, lines, remotesOf } from "./git.mjs"
import * as machine from "./machine.mjs"
import { isWork } from "./pack.mjs"
import { lookAtRest } from "./rest.mjs"

/** All commits that GitHub has or had of the branches of a clone, as far as it was seen. */
async function seenOf({ path, clone }) {
  const remotes = (await remotesOf(path)).map(({ name }) => name)
  const tips = await git(clone, [
    ...["for-each-ref", "--format=%(objectname)"],
    ...remotes.map((name) => `refs/remotes/${name}/`),
  ])
  return machine.seen(clone, lines(tips))
}

/**
 * Looks at folders, and at what else their clones have. A part that fails goes to `failed`
 * and does not keep back the others. Rows have the bytes of their bundle in `bundle`.
 */
export async function lookAtAll(places, { since = 0, failed }) {
  const settled = machine.settledRows()
  // The work that a session dropped with `done` stays in its folder, and in no save.
  const known = (row) =>
    row.bundle && machine.isSettled(row, settled)
      ? { ...row, bundle: null, settled: true }
      : row
  const folders = []
  const rest = []
  const leftOut = []
  const clones = new Map()
  for (const place of places)
    try {
      if (!clones.has(place.clone))
        clones.set(place.clone, { ...place, folders: [], seen: [] })
      const its = clones.get(place.clone)
      if (its.folders.length === 0) its.seen = await seenOf(place)
      const row = { ...(await lookAt(place, its.seen)), own: place.own ?? true }
      its.folders.push(row)
      folders.push(known(row))
    } catch (error) {
      await failed({ path: place.path }, error)
    }
  for (const { repo, clone, folders: its, seen } of clones.values())
    try {
      const shown = its.map((row) => row.head).filter(Boolean)
      const found = await lookAtRest({ repo, clone }, { shown, seen, since })
      rest.push(...found.rows.map(known).filter((row) => row.bundle))
      leftOut.push(...found.leftOut.map((what) => `${repo} ${what}`))
    } catch (error) {
      await failed({ clone }, error)
    }
  return { folders, rest, leftOut }
}

/** The ktrader folders that a session has to do with. */
async function placesOf(entry, said, since, last) {
  const lanes = machine.lanesOf(entry.name).map(({ folder }) => [folder, 1])
  const before = (last?.status.folders ?? []).filter((row) => row.bundle)
  // A cloud machine belongs to one session, so every folder on it is that session's.
  if (entry.cloud)
    return findFolders({
      roots: [...machine.CLOUD_ROOTS, ...lanes],
      paths: [
        ...said.folders,
        ...said.mentioned,
        ...before.map(({ path }) => path),
      ],
      trees: true,
    })
  const places = await findFolders({
    roots: lanes,
    paths: [
      ...said.folders,
      ...before.filter(({ own }) => own).map(({ path }) => path),
    ],
  })
  const has = new Set(places.map(({ path }) => path))
  for (const place of await findFolders({ paths: said.mentioned })) {
    if (has.has(place.path)) continue
    if (await attempt(changedSince(place.path, since), true))
      places.push({ ...place, own: false })
  }
  return places
}

/**
 * `last` is the save before: { status, file(name) }, or null. A part that cannot be read now
 * stays as it was there, because what is on GitHub can be its only good copy.
 * `mark` is the same for two saves with nothing new between them.
 */
export async function recordOf(entry, words, now, last) {
  const said = words.read(now)
  const since = entry.cloud ? 0 : Math.min(entry.since, said.startedAt)
  const problems = []
  const files = {}
  const keep = ({ bundle, ...row }) => {
    // Work that a session took over stays with that lane, whoever does it.
    const lane = machine.laneOf(row.clone)
    if (lane) Object.assign(row, { lane: lane.lane, whole: lane.whole })
    if (lane && lane.session !== entry.name) row.own = false
    if (!bundle) return { ...row, bundle: null }
    const name = `${Object.keys(files).length}.bundle`
    files[name] = bundle
    return { ...row, bundle: name }
  }
  const old = { folders: [], rest: [] }
  const keepOld = async (kind, is) => {
    for (const row of last?.status[kind].filter(is) ?? []) {
      const bundle = row.bundle && (await last.file(row.bundle))
      if (bundle)
        old[kind].push({ ...row, bundle, old: row.old ?? last.status.savedAt })
    }
  }
  const failed = async ({ path, clone }, error) => {
    // A folder that went away in the meantime. Its commits are in the rest of its clone.
    if (!existsSync(path ?? clone)) return
    problems.push(`${path ?? clone}: ${error.message}`)
    if (path) await keepOld("folders", (row) => row.path === path)
    else await keepOld("rest", (row) => row.clone === clone)
  }

  const places = (await placesOf(entry, said, since, last)).filter(
    ({ clone }) => !machine.isFilling(clone)
  )
  const found = await lookAtAll(places, { since, failed })
  for (const { path, bundle } of last?.status.folders ?? [])
    if (
      bundle &&
      existsSync(join(path, ".git")) &&
      !places.some((place) => place.path === path) &&
      (await attempt(remotesOf(path), null)) === null
    )
      await failed({ path }, new Error("git cannot read it"))
  const status = {
    version: 1,
    session: entry.name,
    machine: entry.cloud ? "cloud" : hostname(),
    machineId: machine.machineId(),
    title: said.title,
    state: said.state,
    activeAt: new Date(said.activeAt).toISOString(),
    askedAt: said.askedAt,
    folders: [...found.folders, ...old.folders].map(keep),
    rest: [...found.rest, ...old.rest].map(keep),
    ...{ leftOut: found.leftOut, problems },
  }
  return { status, files, text: said.text, mark: machine.hash(status) }
}

/** What a save lacks although it is work, and not a secret. */
export const lackingIn = ({ folders, rest, leftOut }) => [
  ...(leftOut ?? []),
  ...[...folders, ...rest].flatMap((row) =>
    (row.leftOut ?? [])
      .filter(isWork)
      .map((what) => join(row.path ?? row.clone, what))
  ),
]

/** progress.md of a save, for whoever goes on. */
export const pageOf = ({ status, text }) => {
  const without = (row) =>
    row.withoutCommits
      ? `Its files only, because of ${row.withoutCommits}.`
      : ""
  const more = (row) =>
    [
      without(row),
      row.old ? `It could not be read again since ${row.old}.` : "",
      row.leftOut.length ? `Left out: ${row.leftOut.join(", ")}.` : "",
    ].filter(Boolean)
  return `# ${status.title}

Session ${status.session} on ${status.machine}. State: ${status.state}. Last active ${status.activeAt}, saved ${status.savedAt}.

## Folders

${[
  ...status.folders.map((row) =>
    [
      `- ${row.path}: ${row.repo}, branch ${row.branch ?? "(none)"}, last commit "${row.last}".`,
      ...(row.doing ? [`In the middle of ${row.doing}.`] : []),
      row.bundle
        ? `Not on GitHub: ${row.unpushed} commits and ${row.changed} files, in ${row.bundle}.`
        : row.settled
          ? "Work that nobody needs any more is still in it."
          : "Everything is on GitHub.",
      ...more(row),
    ].join(" ")
  ),
  ...status.rest.map((row) =>
    [
      `- ${row.clone}: ${row.kind} ${row.name}, which no folder shows. ${row.ahead} commits that GitHub does not have, in ${row.bundle}: "${row.title}".`,
      ...more(row),
    ].join(" ")
  ),
  ...status.leftOut.map((what) => `- NOT SAVED: ${what}`),
  ...status.problems.map((problem) => `- NOT SAVED: ${problem}`),
].join("\n")}

${text}
`
}
