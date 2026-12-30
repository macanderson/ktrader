/** How a session takes a lane of lanes.mjs, gets its saved work, and gives it back. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { NO_WORK } from "./facts.mjs"
import { git, lines, run } from "./git.mjs"
import { claimsIn, keysOf, open, partsOf, safe, workOf } from "./lanes.mjs"
import { PRIVATE } from "./store.mjs"

/** Where `take` puts the folders of a lane. */
const WORK = process.env.KTRADER_WORK ?? join(homedir(), "ktrader-work")
const HUB = process.env.KTRADER_CLONES ?? "https://github.com/macanderson"

/** Brings one bundle into a clone as refs/saved/<n>. */
async function unpack(store, save, row, clone, number, folder) {
  const bundle = await store.file(save.commit, row.bundle)
  if (!bundle) throw new Error(`${row.bundle} is not in the save`)
  const file = join(folder, `${number}.bundle`)
  writeFileSync(file, bundle)
  // git reads a bundle only when a ref leads to each commit that it builds on.
  for (const sha of row.needs) {
    await git(clone, ["cat-file", "-e", `${sha}^{commit}`]).catch(() =>
      git(clone, ["fetch", "-q", "origin", sha], { wait: 180_000 })
    )
    await git(clone, ["update-ref", `refs/saved/needs/${sha}`, sha])
  }
  const ref = `refs/saved/${number}`
  await git(clone, ["fetch", "-q", file, `+refs/heads/save:${ref}`])
  return ref
}

/** Makes the unsaved files of a folder unsaved again, and goes on with a merge. */
async function undo(place, branch, row) {
  if (!row.onTop) return
  const [, first] = (
    await git(place, ["rev-list", "--parents", "-n1", "HEAD"])
  ).split(" ")
  if (!first) {
    // The branch had no commit yet.
    await git(place, ["update-ref", "-d", `refs/heads/${branch}`])
    return void (await git(place, ["read-tree", "--empty"]))
  }
  await git(place, ["reset", "-q", "HEAD^"])
  if (row.merge.length === 0) return
  const [head, message] = lines(
    await git(place, [
      ...["rev-parse", "--path-format=absolute"],
      ...["--git-path", "MERGE_HEAD", "--git-path", "MERGE_MSG"],
    ])
  )
  writeFileSync(head, `${row.merge.join("\n")}\n`)
  writeFileSync(message, `Merge ${row.merge.join(" ")} into ${branch}\n`)
}

/**
 * Puts all saved work of a lane back into folders of its own, one clone per repository.
 * One part that fails does not keep back the others. Returns a line for each part.
 */
async function restore(store, saves, folder) {
  const done = []
  const clones = new Map()
  const cloneOf = (repo) => {
    if (!clones.has(repo)) {
      const clone = join(folder, repo)
      const args = ["clone", "-q", `${HUB}/${repo}.git`, clone]
      const made = git(folder, args, { wait: 300_000 }).then(() => clone)
      clones.set(repo, made)
    }
    return clones.get(repo)
  }
  const used = new Set()
  const nameFor = (repo, wanted, number) => {
    const taken =
      !wanted || NO_WORK.test(wanted) || used.has(`${repo}:${wanted}`)
    const name = taken ? `${wanted ?? "work"}-saved-${number}` : wanted
    used.add(`${repo}:${name}`)
    return name
  }
  let number = 0
  // The newest save comes first, so its branches keep their names. Folders come before
  // branches that no folder showed, and stashes last, the newest on top.
  for (const save of saves) {
    const rest = save.rest.filter((row) => row.kind === "branch")
    const stashes = save.rest.filter((row) => row.kind === "stash").reverse()
    const wanted = new Set(workOf(save))
    for (const row of [...save.folders, ...rest, ...stashes]) {
      if (!wanted.has(row)) continue
      const n = number++
      const from = `${row.path ?? `${row.kind} ${row.name} of ${row.clone}`} on ${save.machine}, saved by ${save.session}`
      try {
        const clone = await cloneOf(row.repo)
        const ref = await unpack(store, save, row, clone, n, folder)
        if (row.kind === "stash") {
          await git(clone, ["stash", "store", "-m", row.title, ref])
          done.push(`- ${clone}: stash "${row.title}". Was ${from}.`)
          continue
        }
        const branch = nameFor(row.repo, row.branch ?? row.name, n)
        if (row.kind === "branch") {
          await git(clone, ["branch", "-f", "--no-track", branch, ref])
          done.push(
            `- ${clone}: branch ${branch}, not checked out, ${row.ahead} commits that GitHub does not have, the last one "${row.title}". Was ${from}.`
          )
          continue
        }
        const place = join(folder, `${row.repo}-${n}-${safe(row.name)}`)
        await git(clone, ["worktree", "add", "-q", "--detach", place, ref])
        await git(place, ["switch", "-q", "-C", branch, "--no-track"])
        await undo(place, branch, row)
        done.push(
          [
            `- ${place}: branch ${branch}, ${row.unpushed} commits and ${row.changed} files that GitHub does not have. Was ${from}.`,
            row.withoutCommits
              ? "Its commits had a secret or were too large, so it is only their files."
              : "",
            row.merge.length
              ? "It is in the middle of a merge: solve the conflicts, then commit."
              : "",
            row.doing
              ? `It was in the middle of ${row.doing}. Here it is a normal branch with the commits that were done.`
              : "",
            row.leftOut.length ? `Missing: ${row.leftOut.join(", ")}.` : "",
          ]
            .filter(Boolean)
            .join(" ")
        )
      } catch (error) {
        done.push(
          `- NOT PUT BACK: ${from}. ${error.message} Its bundle is ${row.bundle} on the branch progress/${save.session} of ktrader-data.`
        )
      }
    }
    for (const left of save.leftOut ?? [])
      done.push(`- NOT SAVED: ${left} of ${save.session}`)
  }
  return done
}

const OWNER = "taken-by"
const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "")

/** The folders that lanes of this name had on this machine, the first free name last. */
function foldersOf(id) {
  const all = [join(WORK, id)]
  while (existsSync(all.at(-1))) all.push(join(WORK, `${id}-${all.length + 1}`))
  return all
}

/** Claims a lane for `session` and prepares it. Returns the text that says where all of it is. */
export async function take(store, id, session, now = Date.now(), from) {
  const state = await open(store, now, from)
  const claimed = state.claims.find((claim) => claim.lane === id)
  // A folder of a lane can hold all there is of somebody's work, so it is never emptied: a
  // session gets its own back, and another one a new folder. BRIEF.md is written last.
  const folders = foldersOf(id)
  const own = folders.find(
    (one) =>
      read(join(one, OWNER)) === session && existsSync(join(one, "BRIEF.md"))
  )
  if (own && claimed?.state === "taken" && claimed.session === session)
    return `${id} is yours already. Go on in ${own}. Read ${join(own, "BRIEF.md")} first.`

  const l = state.lanes.find((one) => one.id === id)
  const issue = state.issues.find((one) => one.id === id)
  if (!l && !issue)
    throw new Error(
      `There is no open lane ${id}. Run list for the lanes of now.`
    )
  const holds = claimed?.state === "taken" && claimed.session === session
  if (l?.busy && !holds)
    throw new Error(`${id} is not free: ${l.busy}. Take another lane.`)
  if (issue?.holder && !holds)
    throw new Error(
      `${id} is not free: ${issue.holder} took it. Take another one.`
    )
  const claim = {
    session,
    state: "taken",
    at: new Date(now).toISOString(),
    text: l?.title ?? issue.title,
    keys: l ? keysOf(l) : [issue.key],
  }
  if (!(await store.claim(id, claim, claimed?.commit ?? "")))
    throw new Error(
      `Another session took ${id} a moment ago. Take another lane.`
    )
  // The other sessions of the lane too: each asks for the claim of its own name.
  for (const { session: other } of l?.saves ?? [])
    if (other !== id && other !== session)
      await store.claim(
        other,
        { ...claim, keys: [], partOf: id },
        state.claims.find((one) => one.lane === other)?.commit ?? ""
      )

  const folder = folders.at(-1)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, OWNER), session)
  const places = l ? await restore(store, l.saves, folder) : []
  const [words = "", ...before] = await Promise.all(
    (l?.saves ?? []).map((save) => store.file(save.commit, "progress.md"))
  )
  before.forEach((text, n) =>
    writeFileSync(join(folder, `before-${n + 1}.md`), text ?? "")
  )
  const deeper = (text) => String(text).replace(/^#/gm, "###")
  const brief = join(folder, "BRIEF.md")
  writeFileSync(
    brief,
    [
      `# ${id}: ${l?.title ?? issue.title}`,
      ...(issue
        ? [`The task is this issue: ${issue.url}`]
        : partsOf(l, now).map((part) => `- ${part}`)),
      "## Saved work, now in folders of your own",
      places.join("\n") ||
        "None. GitHub has everything: check out the branch in a folder of your own.",
      ...(l?.copies.length
        ? [
            `Read a copy with \`git fetch ${PRIVATE} ${l.copies[0].ref}\` in a clone of its repository. FETCH_HEAD is then the owner's folder as one commit.`,
          ]
        : []),
      ...(before.length
        ? [
            `What earlier sessions of this work saved, the newest first: ${before.map((_, n) => join(folder, `before-${n + 1}.md`)).join(", ")}. Read them for what the newest one does not say.`,
          ]
        : []),
      ...(l?.notes ?? []).map(
        (note) => `## Note ${note.name}\n\n${deeper(note.text)}`
      ),
      ...(String(words)
        ? [`## What the session saved\n\n${deeper(words)}`]
        : []),
    ].join("\n\n") + "\n"
  )
  return `${id} is yours. Read ${brief} first.\n${places.join("\n")}`
}

/** Gives a lane back: "done", or "free" for somebody else to go on. */
export async function giveBack(
  store,
  id,
  session,
  state,
  text,
  now = Date.now()
) {
  await store.fetch()
  const claims = await claimsIn(store)
  const claim = claims.find((one) => one.lane === id)
  if (claim?.state !== "taken" || claim.session !== session)
    throw new Error(
      claim?.state === "taken"
        ? `${id} is not yours: ${claim.session} took it at ${claim.at}. Leave it alone.`
        : `${id} is not yours: you did not take it, or you gave it back already.`
    )
  const parts = claims.filter(
    (one) =>
      one === claim ||
      (one.partOf === id && one.state === "taken" && one.session === session)
  )
  const at = new Date(now).toISOString()
  for (const { lane, commit, keys, partOf } of parts)
    if (
      !(await store.claim(
        lane,
        { session, state, at, text, keys, partOf },
        commit
      ))
    )
      throw new Error(`Someone else changed the claim of ${lane}. Run list.`)
}
