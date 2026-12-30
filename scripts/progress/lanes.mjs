/**
 * All open work on ktrader as lanes, and how a session takes one.
 *
 * A lane is work that one session finishes: a saved session with everything it had open,
 * else a pull request, else a note, else a branch, else a copy of a folder on the owner's
 * computer. Work that belongs together is one lane, so two sessions never share a branch.
 *
 *   busy   somebody works on it: something changed in the last 20 minutes, or it is claimed
 *   free   take it
 *
 * Notes, branches and copies that nobody touched for a day are one lane, "leftovers".
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { git, run } from "./git.mjs"
import { PRIVATE } from "./store.mjs"

const REPOS = ["ktrader", "ktrader-data", "ktrader-contracts"]
const QUIET = 20 * 60_000
const DAY = 24 * 3600_000
/** Branches that hold no work of their own. */
const NO_WORK = /^(?:main|handoff.*|(?:progress|claims)\/.*)$/
const ENDED = /^(?:done|finished|merged|replaced|closed|handed over)\b/i
/** Where `take` puts the folders of a lane. */
const WORK = process.env.KTRADER_WORK ?? join(homedir(), "ktrader-work")
const HUB = process.env.KTRADER_CLONES ?? "https://github.com/macanderson"

const api = async (path) => JSON.parse(await run(".", "gh", ["api", path]))

/** All pages. `gh api --paginate` can stop after the first one without a word. */
async function pages(path, most = 10) {
  const all = []
  for (let page = 1; page <= most; page++) {
    const some = await api(
      `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`
    )
    all.push(...some)
    if (some.length < 100) break
  }
  return all
}

/** What the checks of a commit say, in a few words. */
export function checksOf(runs) {
  const failed = runs
    .filter((r) =>
      /failure|timed_out|cancelled|action_required/.test(r.conclusion)
    )
    .map((r) => r.name)
  const left = runs.filter((r) => r.status !== "completed").length
  if (runs.length === 0) return "no checks"
  if (failed.length) return `failed: ${failed.join(", ")}`
  return left ? `${left} of ${runs.length} still run` : "all green"
}

/** What GitHub knows of one repository. Swapped for made-up answers in tests. */
export async function readRepository(repo) {
  const at = `repos/macanderson/${repo}`
  const [open, closed, branches, issues] = await Promise.all([
    pages(`${at}/pulls?state=open`),
    pages(`${at}/pulls?state=closed&sort=updated&direction=desc`, 4),
    pages(`${at}/branches`),
    pages(`${at}/issues?state=open`),
  ])
  const pulls = await Promise.all(
    open.map(async (pull) => {
      const [head, checks] = await Promise.all([
        api(`${at}/commits/${pull.head.sha}`),
        api(`${at}/commits/${pull.head.sha}/check-runs?per_page=100`),
      ])
      return {
        number: pull.number,
        title: pull.title,
        draft: pull.draft,
        branch: pull.head.ref,
        base: pull.base.ref,
        url: pull.html_url,
        head: pull.head.sha,
        checks: checksOf(checks.check_runs),
        changedAt: Date.parse(head.commit.committer.date),
      }
    })
  )
  const ended = new Set(
    closed.map((pull) => `${pull.head.ref} ${pull.head.sha}`)
  )
  const withPull = new Set(pulls.map((pull) => pull.branch))
  const loose = []
  for (const { name, commit } of branches) {
    if (NO_WORK.test(name) || withPull.has(name)) continue
    if (ended.has(`${name} ${commit.sha}`)) continue
    const compared = await api(
      `${at}/compare/main...${encodeURIComponent(name)}?per_page=100`
    )
    if (compared.ahead_by === 0) continue
    const last = compared.commits.at(-1).commit
    loose.push({
      name,
      ahead: compared.ahead_by,
      title: last.message.split("\n")[0],
      changedAt: Date.parse(last.committer.date),
    })
  }
  return {
    repo,
    pulls,
    merged: closed
      .filter((pull) => pull.merged_at)
      .map((pull) => pull.head.ref),
    branches: loose,
    issues: issues
      .filter((issue) => !issue.pull_request)
      .map((issue) => ({
        number: issue.number,
        title: issue.title,
        url: issue.html_url,
        labels: issue.labels.map((label) => label.name),
      })),
  }
}

/** The notes on the branch `handoff`, and the copies that the owner's computer made. */
async function readNotes(store) {
  const [handoff] = await store.names("notes-of")
  if (!handoff) return { notes: [], copies: [] }
  const history = await git(store.path, [
    ...["log", "--format=@%ct", "--name-only", handoff.commit, "--", "notes"],
  ])
  const changed = new Map()
  let time = 0
  for (const line of history.split("\n")) {
    if (line.startsWith("@")) time = Number(line.slice(1)) * 1000
    else if (line && !changed.has(line)) changed.set(line, time)
  }
  const files = (
    await git(store.path, [
      "ls-tree",
      "-z",
      "--name-only",
      handoff.commit,
      "notes/",
    ])
  )
    .split("\0")
    .filter((file) => file.endsWith(".md") && !file.includes("_TEMPLATE"))
  const notes = await Promise.all(
    files.map(async (file) => {
      const text = String(await store.file(handoff.commit, file))
      const field = (name) =>
        new RegExp(`^${name}:\\s*(.+)$`, "m").exec(text)?.[1] ?? ""
      return {
        name: file.slice("notes/".length, -".md".length),
        status: field("Status"),
        where: field("Branch"),
        text,
        changedAt: changed.get(file) ?? 0,
      }
    })
  )
  const page = String(await store.file(handoff.commit, "RESUME.md"))
  const copies = [
    ...page.matchAll(
      /^\| ([^|]+) \| ([^|]+) \|.*\| (refs\/wip\/\S+) \| ([^|]*) \|$/gm
    ),
  ].map(([, folder, where, ref, last]) => {
    const [, repo = "ktrader", branch] = /^(?:(ktrader[\w-]*): )?(.+)$/.exec(
      where
    )
    return { folder, repo, branch, ref, last }
  })
  return { notes, copies }
}

const ago = (time, now) => {
  if (!time) return "not known"
  const minutes = Math.round((now - time) / 60_000)
  if (minutes < 120) return `${minutes} minutes ago`
  if (minutes < 2880) return `${Math.round(minutes / 60)} hours ago`
  return `${Math.round(minutes / 1440)} days ago`
}
const safe = (text) => text.replace(/[^\w.-]+/g, "-")

/** Makes one lane of all notes, branches and copies that nobody touched for a day. */
function gather(lanes, now) {
  const old = lanes.filter(
    (l) =>
      /^(?:note|branch|copy)$/.test(l.kind) &&
      l.pulls.length === 0 &&
      now - l.changedAt > DAY
  )
  if (old.length < 2) return lanes
  return [
    ...lanes.filter((l) => !old.includes(l)),
    {
      id: "leftovers",
      kind: "leftovers",
      title: `${old.length} old notes, branches and copies: which of them still hold work that main lacks?`,
      changedAt: Math.max(...old.map((l) => l.changedAt)),
      pulls: [],
      notes: old.flatMap((l) => l.notes),
      branches: old.flatMap((l) => l.branches),
      copies: old.flatMap((l) => l.copies),
    },
  ]
}

/** Puts all facts together into lanes. Pure: `now` and everything read are arguments. */
export function lanesOf({ repositories, saves, claims, notes, copies }, now) {
  const lanes = []
  const byBranch = new Map()
  const lane = (id, fields) => {
    const made = {
      id,
      pulls: [],
      notes: [],
      branches: [],
      copies: [],
      ...fields,
    }
    lanes.push(made)
    return made
  }
  const claimOf = (id) => claims.find((claim) => claim.lane === id)

  // Sessions first: each takes the branches of its folders with it.
  const newest = [...saves].sort((a, b) => b.activeAt.localeCompare(a.activeAt))
  for (const save of newest) {
    const work = save.folders.filter((row) => row.bundle)
    const claim = claimOf(save.session)
    if (claim?.state === "done" && claim.at >= save.activeAt) continue
    // The turn is over and GitHub has everything: what is open has a pull request.
    if (save.state === "waiting" && work.length === 0) continue
    const made = lane(save.session, {
      kind: "session",
      title: save.title,
      changedAt: Date.parse(save.activeAt),
      // An account without usage left does not come back within 20 minutes.
      stopped: save.state === "limit",
      save,
    })
    for (const row of save.folders)
      if (row.branch && !NO_WORK.test(row.branch)) {
        const key = `${row.repo}:${row.branch}`
        if (!byBranch.has(key)) byBranch.set(key, made)
      }
  }
  for (const { repo, pulls, branches } of repositories) {
    for (const pull of pulls) {
      const key = `${repo}:${pull.branch}`
      const made =
        byBranch.get(key) ??
        lane(`${repo}-${pull.number}`, {
          kind: "pull request",
          title: pull.title,
          changedAt: 0,
        })
      made.changedAt = Math.max(made.changedAt, pull.changedAt)
      made.pulls.push({ repo, ...pull })
      byBranch.set(key, made)
    }
    for (const branch of branches) {
      const key = `${repo}:${branch.name}`
      const made =
        byBranch.get(key) ??
        lane(`${repo}-${safe(branch.name)}`, {
          kind: "branch",
          title: branch.title,
          changedAt: 0,
        })
      made.changedAt = Math.max(made.changedAt, branch.changedAt)
      made.branches.push({ repo, ...branch })
      byBranch.set(key, made)
    }
  }
  const merged = repositories.flatMap(({ repo, merged: some }) =>
    some.map((branch) => ({ repo, branch }))
  )
  for (const note of notes) {
    if (ENDED.test(note.status) || now - note.changedAt > 14 * DAY) continue
    const top = note.where || note.text.slice(0, 2000)
    const key = [...byBranch.keys()].find((branch) =>
      top.includes(branch.slice(branch.indexOf(":") + 1))
    )
    // A branch that is on main already: its notes can still name work that is left.
    const after =
      !key && merged.find(({ branch }) => note.where.includes(branch))
    if (after && !byBranch.has(`${after.repo}:${after.branch}`))
      byBranch.set(
        `${after.repo}:${after.branch}`,
        lane(`after-${after.repo}-${safe(after.branch)}`, {
          kind: "note",
          title: `${after.branch} is merged. Which work that its notes name is still open?`,
          changedAt: 0,
        })
      )
    const made =
      lanes.find((l) => l.kind === "session" && note.text.includes(l.id)) ??
      byBranch.get(key || `${after?.repo}:${after?.branch}`) ??
      lane(`note-${safe(note.name)}`, {
        kind: "note",
        title: `${note.name}: ${note.status || "no status"}`,
        changedAt: 0,
      })
    made.changedAt = Math.max(made.changedAt, note.changedAt)
    made.notes.push(note)
  }
  for (const copy of copies) {
    const made =
      byBranch.get(`${copy.repo}:${copy.branch}`) ??
      lane(`copy-${safe(copy.ref.slice("refs/wip/".length))}`, {
        kind: "copy",
        title: `Files on the owner's computer in ${copy.folder}`,
        changedAt: 0,
      })
    made.copies.push(copy)
  }
  return gather(lanes, now)
    .filter((l) => {
      const claim = claimOf(l.id)
      return claim?.state !== "done" || Date.parse(claim.at) < l.changedAt
    })
    .map((l) => {
      const claim = claimOf(l.id)
      const holder =
        claim?.state === "taken" &&
        Math.max(
          Date.parse(claim.at),
          Date.parse(
            saves.find((save) => save.session === claim.session)?.activeAt ?? 0
          )
        )
      const claimed = Boolean(holder) && now - holder < QUIET
      const moving = !l.stopped && now - l.changedAt < QUIET
      return {
        ...l,
        busy: claimed
          ? `${claim.session} took it`
          : moving
            ? `something changed ${ago(l.changedAt, now)}`
            : null,
        lastWord: claim?.state === "free" ? claim.text : undefined,
      }
    })
}

/** Everything that is open, read from GitHub now. `read` is swapped in tests. */
export async function open(store, now, read = readRepository) {
  await store.fetch()
  const problems = []
  const [repositories, { notes, copies }, saves, claims] = await Promise.all([
    Promise.all(
      REPOS.map((repo) =>
        read(repo).catch((error) => {
          problems.push(`${repo} could not be read: ${error.message}`)
          return { repo, pulls: [], merged: [], branches: [], issues: [] }
        })
      )
    ),
    readNotes(store),
    store.names("saves").then((all) =>
      Promise.all(
        all.map(async ({ commit }) => {
          const save = await store.json(commit, "status.json")
          return save && { ...save, commit }
        })
      )
    ),
    store.names("claims").then((all) =>
      Promise.all(
        all.map(async ({ name, commit }) => {
          const claim = await store.json(commit, "claim.json")
          return claim && { ...claim, lane: name, commit }
        })
      )
    ),
  ])
  const facts = {
    repositories,
    saves: saves.filter(Boolean),
    claims: claims.filter(Boolean),
    notes,
    copies,
  }
  return {
    now,
    problems,
    lanes: lanesOf(facts, now),
    claims: facts.claims,
    issues: repositories.flatMap(({ repo, issues }) =>
      issues.map((issue) => ({ repo, ...issue }))
    ),
    owner: notes
      .filter(
        (note) =>
          now - note.changedAt < 3 * DAY && !/^replaced/i.test(note.status)
      )
      .map((note) => ({
        note: note.name,
        asks: (
          /^## Needs Mac\n+([\s\S]*?)(?=\n## |$)/m.exec(note.text)?.[1] ?? ""
        ).trim(),
      }))
      .filter(
        ({ asks }) => asks && !/^[-*\s]*(?:nothing|none|no\b)/i.test(asks)
      ),
  }
}

const ORDER = ["session", "pull request", "note", "branch", "copy", "leftovers"]

/** What is in a lane, in one line for each part. */
function partsOf(l, now) {
  const work = l.save?.folders.filter((row) => row.bundle) ?? []
  return [
    ...(l.save
      ? [
          `session ${l.save.state}${l.stopped ? " (its account has no usage left)" : ""}, ${work.length} folders with work that is only in its save`,
        ]
      : []),
    ...l.pulls.map(
      (p) =>
        `[${p.repo}#${p.number}](${p.url})${p.draft ? ", a draft" : ""}, into ${p.base}, ${p.checks}: ${p.title}`
    ),
    ...l.branches.map(
      (b) => `${b.repo} branch ${b.name}, ${b.ahead} commits that main lacks`
    ),
    ...l.notes.map(
      (n) =>
        `note ${n.name}, changed ${ago(n.changedAt, now)}: ${n.status.slice(0, 160)}`
    ),
    ...l.copies.map((c) => `copy of ${c.folder}: ${c.ref} in ktrader-data`),
  ]
}

export function list({ now, lanes, issues, owner, problems }, json = false) {
  const free = lanes
    .filter((l) => !l.busy)
    .sort(
      (a, b) =>
        ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) ||
        b.changedAt - a.changedAt
    )
  const busy = lanes.filter((l) => l.busy)
  const ready = issues.filter((issue) =>
    issue.labels.some((label) => /^status: (?:ready|in progress)$/.test(label))
  )
  if (json)
    return JSON.stringify(
      {
        free: free.map((l) => ({
          id: l.id,
          kind: l.kind,
          title: l.title,
          parts: partsOf(l, now),
          lastWord: l.lastWord,
        })),
        busy: busy.map((l) => ({ id: l.id, title: l.title, why: l.busy })),
        ready: ready.map(({ repo, number, title, url }) => ({
          id: `${repo}-issue-${number}`,
          title,
          url,
        })),
        owner,
        problems,
      },
      null,
      1
    )
  const show = (l) =>
    [
      `- **${l.id}** (${l.kind}): ${l.title}${l.busy ? `. BUSY: ${l.busy}` : `. Last change ${ago(l.changedAt, now)}`}`,
      ...(l.lastWord ? [`  - given back: ${l.lastWord}`] : []),
      ...partsOf(l, now).map((part) => `  - ${part}`),
    ].join("\n")
  return [
    `# Open work on ktrader, ${new Date(now).toISOString().slice(0, 16)} UTC`,
    ...problems.map((problem) => `**INCOMPLETE:** ${problem}`),
    `## Free: ${free.length}. Take one with \`node scripts/progress.mjs take <lane>\``,
    free.map(show).join("\n") || "None.",
    `## Busy: ${busy.length}. Leave these alone`,
    busy.map(show).join("\n") || "None.",
    `## Issues that are ready: ${ready.length}. For when no lane is free`,
    ready
      .map((i) => `- **${i.repo}-issue-${i.number}**: ${i.title}. ${i.url}`)
      .join("\n") || "None.",
    `## What notes ask of the owner: ${owner.length}. Some of it can be done by now`,
    owner
      .map(
        ({ note, asks }) =>
          `- ${note}: ${asks.replace(/\s+/g, " ").slice(0, 400)}`
      )
      .join("\n") || "None.",
  ].join("\n\n")
}

/** A clone for the lane, and in it a folder for each part of the saved work. */
async function restore(store, save, folder) {
  const done = []
  const branches = new Set()
  const clones = new Map()
  for (const row of save.folders.filter((one) => one.bundle)) {
    if (!clones.has(row.repo)) {
      const clone = join(folder, row.repo)
      await run(
        folder,
        "git",
        ["clone", "-q", `${HUB}/${row.repo}.git`, clone],
        {
          wait: 300_000,
        }
      )
      clones.set(row.repo, clone)
    }
    const clone = clones.get(row.repo)
    const number = row.bundle.replace(".bundle", "")
    const file = join(folder, row.bundle)
    writeFileSync(file, await store.file(save.commit, row.bundle))
    // git reads a bundle only when a ref leads to each commit that it builds on.
    for (const sha of row.needs) {
      await git(clone, ["cat-file", "-e", `${sha}^{commit}`]).catch(() =>
        git(clone, ["fetch", "-q", "origin", sha], { wait: 180_000 })
      )
      await git(clone, ["update-ref", `refs/saved/needs/${sha}`, sha])
    }
    await git(clone, [
      "fetch",
      "-q",
      file,
      `+refs/heads/save:refs/saved/${number}`,
    ])
    let branch = row.branch ?? `saved-${number}`
    if (branches.has(`${row.repo}:${branch}`) || NO_WORK.test(branch))
      branch = `${branch}-saved-${number}`
    branches.add(`${row.repo}:${branch}`)
    const place = join(folder, `${row.repo}-${number}-${safe(row.name)}`)
    await git(clone, [
      "worktree",
      "add",
      "-q",
      "--detach",
      place,
      `refs/saved/${number}`,
    ])
    await git(place, ["switch", "-q", "-C", branch, "--no-track"])
    // The last commit only carries the files that were not committed.
    if (row.changed > 0) await git(place, ["reset", "-q", "HEAD^"])
    done.push(
      `- ${place}: branch ${branch}, was ${row.path} on ${save.machine}. ${row.unpushed} commits and ${row.changed} files that GitHub does not have.${row.leftOut.length ? ` Missing: ${row.leftOut.join(", ")}.` : ""}`
    )
  }
  return done
}

/** Claims a lane for `session` and prepares it. Returns the text that says where all of it is. */
export async function take(store, id, session, now = Date.now(), read) {
  const state = await open(store, now, read)
  const issue = state.issues.find((i) => `${i.repo}-issue-${i.number}` === id)
  const l = state.lanes.find((one) => one.id === id)
  const claim = state.claims.find((one) => one.lane === id)
  if (!l && !issue)
    throw new Error(
      `There is no open lane ${id}. Run list for the lanes of now.`
    )
  if (l?.busy && claim?.session !== session)
    throw new Error(`${id} is not free: ${l.busy}. Take another lane.`)
  if (
    issue &&
    claim?.state === "taken" &&
    claim.session !== session &&
    now - Date.parse(claim.at) < 6 * 3600_000
  )
    throw new Error(
      `${id} is not free: ${claim.session} took it. Take another one.`
    )
  const mine = {
    session,
    state: "taken",
    at: new Date(now).toISOString(),
    text: l?.title ?? issue.title,
  }
  if (!(await store.claim(id, mine, claim?.commit ?? "")))
    throw new Error(
      `Another session took ${id} a moment ago. Take another lane.`
    )

  // What is in a folder of a lane can be all there is of somebody's work. So it is never
  // emptied: a session gets its own folder back, and the next one a new folder.
  let folder = join(WORK, id)
  if (
    claim?.state === "taken" &&
    claim.session === session &&
    existsSync(folder)
  )
    return `${id} is yours already. Go on in ${folder}. Read ${join(folder, "BRIEF.md")} first.`
  for (let n = 2; existsSync(folder); n++) folder = join(WORK, `${id}-${n}`)
  mkdirSync(folder, { recursive: true })
  const folders = l?.save ? await restore(store, l.save, folder) : []
  const words = l?.save
    ? String(await store.file(l.save.commit, "progress.md"))
    : ""
  const brief = join(folder, "BRIEF.md")
  writeFileSync(
    brief,
    [
      `# ${id}: ${l?.title ?? issue.title}`,
      ...(issue
        ? [`The task is this issue: ${issue.url}`]
        : partsOf(l, now).map((part) => `- ${part}`)),
      "## Saved work, now in folders of your own",
      folders.join("\n") ||
        "None. GitHub has everything: check out the branch in a folder of your own.",
      ...(l?.copies.length
        ? [
            `Read a copy with \`git fetch ${PRIVATE} ${l.copies[0].ref}\` in a clone of its repository. FETCH_HEAD is then the owner's folder as one commit.`,
          ]
        : []),
      ...(l?.notes ?? []).map(
        (note) => `## Note ${note.name}\n\n${note.text.replace(/^#/gm, "###")}`
      ),
      ...(words
        ? [`## What the session saved\n\n${words.replace(/^#/gm, "###")}`]
        : []),
    ].join("\n\n") + "\n"
  )
  return `${id} is yours. Read ${brief} first.\n${folders.join("\n")}`
}
