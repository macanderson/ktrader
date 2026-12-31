/** How a session takes a lane of lanes.mjs, and gives it back. restore.mjs unpacks its work. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { Problem, attempt, findFolders, git, lines } from "./git.mjs"
import { keysOf } from "./lanes.mjs"
import { claimsIn, open, partsOf } from "./list.mjs"
import { WORK, lanesOf, nameLane, settle } from "./machine.mjs"
import { lackingIn, lookAtAll } from "./record.mjs"
import { restore } from "./restore.mjs"
import { PRIVATE } from "./store.mjs"

const deeper = (text) => String(text).replace(/^#/gm, "###")

/** A new folder with the work of a lane. It is whole when every part is in it. */
async function fill(store, id, session, what) {
  let folder = join(WORK, id)
  for (let n = 2; existsSync(folder); n++) folder = join(WORK, `${id}-${n}`)
  mkdirSync(folder, { recursive: true })
  nameLane(folder, id, session, { filler: process.pid })
  const places = await restore(store, what, folder)
  const whole = !places.some((place) => place.startsWith("- NOT PUT BACK"))
  nameLane(folder, id, session, { whole })
  return { folder, places }
}

/** Writes BRIEF.md, which says all that is known about the lane. */
async function brief(
  store,
  { id, title, l, issue, now },
  saves,
  folder,
  places
) {
  const [words, ...before] = await Promise.all(
    saves.map((save) => store.file(save.commit, "progress.md"))
  )
  const pathOf = (n) => join(folder, `before-${n + 1}.md`)
  before.forEach((text, n) => writeFileSync(pathOf(n), text ?? ""))
  const path = join(folder, "BRIEF.md")
  writeFileSync(
    path,
    [
      `# ${id}: ${title}`,
      ...(issue ? [`The task is this issue: ${issue.url}`] : []),
      ...(l
        ? [
            partsOf(l, now)
              .map((part) => `- ${part}`)
              .join("\n"),
          ]
        : []),
      "## Your folders",
      places.join("\n"),
      ...(l?.copies.length
        ? [
            `Read a copy with \`git fetch ${PRIVATE} ${l.copies[0].ref}\` in a clone of its repository. FETCH_HEAD is then the owner's folder as one commit.`,
          ]
        : []),
      ...(before.length
        ? [
            `What earlier sessions of this work saved, the newest first: ${before.map((_, n) => pathOf(n)).join(", ")}. Read them for what the newest one does not say.`,
          ]
        : []),
      ...(l?.notes ?? []).map(
        (note) => `## Note ${note.name}\n\n${deeper(note.text)}`
      ),
      ...(words ? [`## What the session saved\n\n${deeper(words)}`] : []),
    ].join("\n\n") + "\n"
  )
  return path
}

/**
 * The parts of a lane whose work is in no other part. Whoever took the lane last got all that
 * its claim names, so what that session saved since is the newer state of the same work.
 */
function notInside(l, claim) {
  const keys = keysOf(l)
  const after = l.saves.find(
    (part) =>
      part.session === claim?.session &&
      part.lane === l.id &&
      [...part.folders, ...part.rest].every((row) => row.whole)
  )
  return l.saves.filter(({ id, session }) => {
    const key = `session:${id}`
    return !after || session === claim.session || claim.keys[key] !== keys[key]
  })
}

/**
 * Claims a lane for `session` and prepares it. Returns the text that says where all of it is.
 * For a lane that the session has already, it brings what is new since.
 */
export async function take(store, id, session, now = Date.now(), from) {
  const state = await open(store, now, from)
  const old = state.claims.find((claim) => claim.lane === id)
  const mine = old?.session === session && old.state !== "done"
  const holds = mine && old.state === "taken"
  const l = state.lanes.find((one) => one.id === id)
  const issue = state.issues.find((one) => one.id === id)
  if (!l && !issue && !holds)
    throw new Problem(
      `There is no open lane ${id}. Run list for the lanes of now.`
    )
  if (l?.busy && !holds && l.waitsFor !== session)
    throw new Problem(`${id} is not free: ${l.busy}. Take another lane.`)
  if (issue?.holder && !holds)
    throw new Problem(
      `${id} is not free: ${issue.holder} took it. Take another one.`
    )
  // A folder of a lane can hold all there is of somebody's work, so it is never emptied.
  // BRIEF.md is written last, so a folder without one is not finished.
  const [own] = lanesOf(session)
    .filter((one) => one.lane === id)
    .map(({ folder }) => folder)
    .filter((folder) => existsSync(join(folder, "BRIEF.md")))
  const seen = mine && own ? old.keys : {}
  const keys = {
    ...(l ? keysOf(l) : {}),
    ...(issue ? { [issue.key]: issue.version } : {}),
  }
  const title = l?.title ?? issue?.title ?? old.title
  const claim = {
    ...{ session, state: "taken", at: new Date(now).toISOString() },
    ...{ title, text: title, keys: { ...seen, ...keys } },
    settled: old?.settled ?? {},
  }
  if (!(await store.claim(id, claim, old?.commit ?? "")))
    throw new Problem(
      `Another session took ${id} a moment ago. Take another lane.`
    )
  // The other sessions of the lane too: each asks for the claim of its own name.
  for (const { id: other, lane } of l?.saves ?? [])
    if (!lane && other !== id && other !== session) {
      const its = state.claims.find((one) => one.lane === other)
      const part = { keys: {}, settled: its?.settled ?? {}, partOf: id }
      await store.claim(other, { ...claim, ...part }, its?.commit ?? "")
    }

  const saves = l ? notInside(l, mine && !own ? null : old) : []
  if (mine && own) {
    const news = Object.keys(keys).filter((key) => seen[key] !== keys[key])
    const fresh = saves.filter(
      (part) => part.session !== session && news.includes(`session:${part.id}`)
    )
    const path = join(own, "BRIEF.md")
    if (fresh.length === 0)
      return [
        `${id} is yours already. Go on in ${own}. Read ${path} first.`,
        ...(news.length ? [`Changed since: ${news.join(", ")}.`] : []),
      ].join("\n")
    const what = { saves: fresh }
    const { folder, places } = await fill(store, id, session, what)
    const more = await brief(
      ...[store, { id, title, l, issue, now }, fresh, folder, places]
    )
    return `${id} is yours already, in ${own}. Somebody saved more of it since. Read ${more} too.\n${places.join("\n")}`
  }

  const what = { ...l, issue, saves }
  const { folder, places } = await fill(store, id, session, what)
  for (const part of (l?.saves ?? []).filter((one) => !saves.includes(one)))
    places.push(
      `- Not here: what ${part.session} saved, because ${old.session} went on with it.`
    )
  const path = await brief(
    ...[store, { id, title, l, issue, now }, l?.saves ?? [], folder, places]
  )
  return `${id} is yours. Read ${path} first.\n${places.join("\n")}`
}

/** What is in the folders of a lane and not on GitHub. */
async function leftIn(own) {
  const roots = own.map(({ folder }) => [folder, 1])
  const places = await findFolders({ roots, trees: true })
  const { folders, rest } = await lookAtAll(places, {
    failed: (at, error) => {
      throw new Problem(`${at.path ?? at.clone}: ${error.message}`)
    },
  })
  const rows = [...folders, ...rest]
  return {
    places,
    rows: rows.filter((row) => row.bundle),
    leftOut: lackingIn({ folders, rest }),
  }
}

/**
 * The key of what a session does outside of a lane that it took from somebody else. That is
 * part of the lane while the session has it (`together` in lanes.mjs), and its own after.
 */
const ownKey = (id, { session }) =>
  id === session ? null : `session:${session}`

/** What changed in a lane since its session took it, and is not that session's own doing. */
async function changedIn(id, claim, places, state) {
  const l = state.lanes.find((one) => one.id === id)
  const issue = state.issues.find((one) => one.id === id)
  const keys = {
    ...(l ? keysOf(l) : {}),
    ...(issue ? { [issue.key]: issue.version } : {}),
  }
  const news = []
  for (const [key, version] of Object.entries(keys)) {
    if (claim.keys[key] === version) continue
    if (key === `session:${claim.session}@${id}`) continue
    if (key === ownKey(id, claim)) continue
    if (/^(?:pull|branch):/.test(key)) {
      // A commit in one of its own branches is one that it knows.
      const has = await Promise.all(
        places.map(({ path }) =>
          attempt(
            git(path, ["for-each-ref", "--contains", version, "refs/heads"]),
            ""
          )
        )
      )
      if (has.some((refs) => lines(refs).length)) continue
    }
    news.push(key)
  }
  return { keys, news }
}

/**
 * Gives a lane back: "done", or "free" for somebody else to go on. "done" is refused when it
 * would hide work: what changed since the lane was taken, or what is only in its folders.
 * With `drop`, the latter is work that nobody needs. Returns what the session has to know.
 */
export async function giveBack(
  store,
  id,
  session,
  state,
  text,
  { now = Date.now(), from, drop = false } = {}
) {
  await store.fetch()
  const claims = await claimsIn(store)
  const claim = claims.find((one) => one.lane === id)
  if (claim?.state !== "taken" || claim.session !== session)
    throw new Problem(
      claim?.state === "taken"
        ? `${id} is not yours: ${claim.session} took it at ${claim.at}. Leave it alone.`
        : `${id} is not yours: you did not take it, or you gave it back already.`
    )
  let { settled } = claim
  const words = [`${id}: ${state}`]
  if (state === "done") {
    const own = lanesOf(session).filter((one) => one.lane === id)
    const { places, rows, leftOut } = await leftIn(own)
    const changed = await changedIn(
      ...[id, claim, places, await open(store, now, from)]
    )
    const problems = [
      ...(drop ? [] : rows).map((row) =>
        row.path
          ? `${row.path}: ${row.unpushed} commits and ${row.changed} files that GitHub does not have`
          : `${row.clone}: ${row.kind} ${row.name}, "${row.title}", is not on GitHub`
      ),
      ...changed.news.map((key) => `${key} changed after you took the lane`),
    ]
    if (problems.length)
      throw new Problem(
        [
          `Not done yet: ${id} has work that would be lost from view.`,
          ...problems.map((problem) => `- ${problem}`),
          'Push what is worth keeping, and leave out the rest with `done <lane> "..." --drop`. For what changed, run `take <lane>` again, look at it, and then say done.',
        ].join("\n")
      )
    if (drop) settle(rows)
    // Not deleted here: ignored files can still be of use, and only the session knows.
    if (own.length)
      words.push(
        `Delete ${own.map(({ folder }) => folder).join(" and ")} now: a checkout can have gigabytes.${leftOut.length ? ` Only there, and not on GitHub: ${leftOut.join(", ")}.` : ""}`
      )
    const seen = { ...claim.keys, ...changed.keys }
    // Never settled with the lane: it can be work that only a save has.
    delete seen[ownKey(id, claim)]
    settled = { ...settled, ...seen }
  }
  const parts = claims.filter(
    (one) =>
      one === claim ||
      (one.partOf === id && one.state === "taken" && one.session === session)
  )
  const at = new Date(now).toISOString()
  for (const { lane, commit, ...part } of parts) {
    const { partOf } = part
    if (
      !(await store.claim(
        lane,
        { ...part, state, at, text, settled: partOf ? part.settled : settled },
        commit
      ))
    )
      throw new Problem(`Someone else changed the claim of ${lane}. Run list.`)
  }
  return words.join("\n")
}
