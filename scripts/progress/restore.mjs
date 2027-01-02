/** Puts the saved work of a lane back into folders of its own, for take.mjs. */
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { Clones, HIDDEN, SLOW } from "./clones.mjs"
import { NO_WORK } from "./facts.mjs"
import { git, lines, parts } from "./git.mjs"
import { safe, workOf } from "./lanes.mjs"
import { EMPTY_TREE } from "./pack.mjs"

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

/**
 * Shows the hidden folder when unsaved files lie in it. Otherwise undo() would leave them out of
 * sight, and the next save would not have them.
 */
async function show(place, row, ref) {
  const hidden = HIDDEN[row.repo]
  if (!hidden || !row.onTop) return
  const first = await git(place, ["rev-parse", "-q", "--verify", `${ref}^`])
    .then((sha) => sha.trim())
    .catch(() => EMPTY_TREE)
  const inside = await git(place, [
    ...["diff-tree", "-r", "--name-only", first, ref, "--", `${hidden}/`],
  ])
  if (inside) await git(place, ["sparse-checkout", "disable"], SLOW)
}

/** Makes the unsaved files of a folder unsaved again, and goes on with a merge. */
async function undo(place, branch, row, ref) {
  if (!row.onTop) return
  const [, first] = (
    await git(place, ["rev-list", "--parents", "-n1", "HEAD"])
  ).split(" ")
  const files = await git(place, [
    ...["diff-tree", "-r", "-z", "--name-only", "--diff-filter=A"],
    ...["--no-commit-id", "--root", first ? `${ref}^` : ref],
    ...(first ? [ref] : []),
  ])
  if (first) await git(place, ["reset", "-q", "HEAD^"])
  else {
    // The branch had no commit yet.
    await git(place, ["update-ref", "-d", `refs/heads/${branch}`])
    await git(place, ["read-tree", "--empty"])
  }
  // A file that was added although the project ignores it. A save would not see it any more.
  const forced = parts(files).length
    ? await git(place, ["check-ignore", "-z", "--stdin"], {
        input: files,
      }).catch((error) => {
        if (error.status === 1) return "" // none of them
        throw error
      })
    : ""
  if (forced)
    await git(
      place,
      ["add", "-f", "-N", "--pathspec-from-file=-", "--pathspec-file-nul"],
      { input: forced, env: { GIT_LITERAL_PATHSPECS: "1" } }
    )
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

const notesOn = (row) =>
  [
    row.withoutCommits
      ? `Because of ${row.withoutCommits}, it is only their files.`
      : "",
    row.merge?.length
      ? "It is in the middle of a merge: solve the conflicts, then commit."
      : "",
    row.doing
      ? `It was in the middle of ${row.doing}. Here it is a normal branch with the commits that were done.`
      : "",
    row.old ? `It is from ${row.old}: later it could not be read.` : "",
    row.leftOut.length ? `Missing: ${row.leftOut.join(", ")}.` : "",
  ]
    .filter(Boolean)
    .map((note) => ` ${note}`)
    .join("")

/**
 * Puts all saved work of a lane back, in one clone per repository, and checks out the branches
 * of its pull requests. One part that fails does not keep back the others. Returns a line
 * for each part.
 */
export async function restore(
  store,
  { kind, saves = [], pulls = [], branches = [], issue },
  folder
) {
  const done = []
  const clones = new Clones(folder)
  const used = new Set()
  // A folder that was on no branch has only its own name, and that is no branch's name.
  const nameFor = (repo, wanted, number, folder) => {
    // git cannot have the branches "a" and "a/b" at the same time.
    const taken = [...used].some(
      (one) =>
        one === `${repo}:${wanted}` ||
        one.startsWith(`${repo}:${wanted}/`) ||
        `${repo}:${wanted}`.startsWith(`${one}/`)
    )
    const name =
      !wanted || NO_WORK.test(wanted) || taken
        ? `${(wanted ?? folder).replaceAll("/", "-")}-saved-${number}`
        : wanted
    used.add(`${repo}:${name}`)
    return name
  }
  const putBack = async (save, row, n, from) => {
    const clone = await clones.of(row.repo)
    const ref = await unpack(store, save, row, clone, n, folder)
    if (row.kind === "stash") {
      await git(clone, ["stash", "store", "-m", row.title, ref])
      return `- ${clone}: stash "${row.title}". Was ${from}.${notesOn(row)}`
    }
    const wanted = row.kind === "branch" ? row.name : row.branch
    const branch = nameFor(row.repo, wanted, n, safe(row.name))
    if (row.kind === "branch") {
      await git(clone, ["branch", "-f", "--no-track", branch, ref])
      return `- ${clone}: branch ${branch}, not checked out, ${row.ahead} commits that GitHub does not have, the last one "${row.title}". Was ${from}.${notesOn(row)}`
    }
    const name = `${row.repo}-${n}-${safe(row.name)}`
    const place = await clones.checkOut(row.repo, ref, name)
    await git(place, ["switch", "-q", "-C", branch, "--no-track"])
    await show(place, row, ref)
    await undo(place, branch, row, ref)
    return `- ${place}: branch ${branch}, ${row.unpushed} commits and ${row.changed} files that GitHub does not have. Was ${from}.${notesOn(row)}`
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
      const from = `${row.path ?? `${row.kind} ${row.name} of ${row.clone}`} on ${save.machine}, saved by ${save.session}`
      try {
        done.push(await putBack(save, row, number++, from))
      } catch (error) {
        done.push(
          `- NOT PUT BACK: ${from}. ${error.message} Its bundle is ${row.bundle} on the branch progress/${save.session} of ktrader-data.`
        )
      }
    }
    for (const left of save.leftOut ?? [])
      done.push(`- NOT SAVED: ${left} of ${save.session}`)
  }
  // Work in these folders belongs to the lane, so there is one also when GitHub has it all.
  const open = [
    ...pulls.map(({ repo, branch }) => [repo, branch]),
    ...(kind === "leftovers"
      ? []
      : branches.map(({ repo, name }) => [repo, name])),
  ]
  for (const [repo, branch] of open) {
    if (used.has(`${repo}:${branch}`)) continue
    try {
      const name = `${repo}-${number++}-${safe(branch)}`
      const from = `origin/${branch}`
      const place = await clones.checkOut(repo, from, name)
      await git(place, ["switch", "-q", "-c", branch, "--track", from])
      used.add(`${repo}:${branch}`)
      done.push(`- ${place}: branch ${branch}, as GitHub has it.`)
    } catch (error) {
      done.push(`- NOT CHECKED OUT: ${branch} of ${repo}. ${error.message}`)
    }
  }
  if (done.length === 0) {
    const repo = issue?.repo ?? branches[0]?.repo ?? "ktrader"
    done.push(
      `- ${await clones.of(repo)}: a new clone on main. Make a branch for the work in it.`
    )
  }
  await clones.rest()
  for (const repo of clones.repos())
    if (HIDDEN[repo])
      done.push(
        `- \`${HIDDEN[repo]}/\` of ${repo} is hidden in these folders, because each copy of it takes gigabytes. To see a part of it: \`git sparse-checkout add /${HIDDEN[repo]}/<part>/\``
      )
  return done
}
