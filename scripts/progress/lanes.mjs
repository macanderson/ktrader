/**
 * All open work on ktrader as lanes.
 *
 * A lane is work that one session finishes: a saved session with everything it had open,
 * else a pull request, else a note, else a branch, else a copy of a folder on the owner's
 * computer. Work that belongs together is one lane, so two sessions never share a branch.
 *
 *   busy   somebody works on it: something changed in the last 20 minutes, or it is claimed
 *   free   take it (take.mjs)
 *
 * Notes, branches and copies that nobody touched for a day are one lane, "leftovers".
 *
 * Everything in a lane has a key: "session:<id>", "pull:<repo>:<number>", "note:<name>",
 * "branch:<repo>:<name>", "copy:<ref>", "issue:<repo>:<number>". A claim holds the keys of
 * its lane, and `done` settles exactly these, each until it changes again.
 */
import { NO_WORK, REPOS, readNotes, readRepository } from "./facts.mjs"

const QUIET = 20 * 60_000
const DAY = 24 * 3600_000
const ENDED = /^(?:done|finished|merged|replaced|closed|handed over)\b/i

const ago = (time, now) => {
  if (!time) return "not known"
  const minutes = Math.round((now - time) / 60_000)
  if (minutes < 120) return `${minutes} minutes ago`
  if (minutes < 2880) return `${Math.round(minutes / 60)} hours ago`
  return `${Math.round(minutes / 1440)} days ago`
}
/** For the name of a lane, a folder or a branch. "a/b" and "a-b" stay two names. */
export const safe = (text) =>
  text.replaceAll("/", "+").replace(/[^\w.+-]+/g, "-")
/** What only the save has: folders, branches that no folder shows, and stashes. */
export const workOf = (save) =>
  [...save.folders, ...save.rest].filter((row) => row.bundle)

const newer = (a, b) => b.activeAt.localeCompare(a.activeAt)

/**
 * On a person's computer several sessions can save the same folder or branch. It belongs
 * to the one that was active last. `saves` are sorted, the newest first.
 */
function shared(saves) {
  const seen = new Set()
  const first = (...key) => {
    const text = key.join("\n")
    return !seen.has(text) && Boolean(seen.add(text))
  }
  return saves.map((save) => {
    const machine = save.machine === "cloud" ? save.session : save.machine
    return {
      ...save,
      folders: save.folders.filter((row) =>
        first(machine, "folder", row.path, row.branch)
      ),
      rest: save.rest.filter((row) =>
        first(
          machine,
          row.kind,
          row.clone,
          row.kind === "stash" ? row.commit : row.name
        )
      ),
    }
  })
}

const branchesOf = (save) =>
  [
    ...save.folders.map((row) => [row.repo, row.branch]),
    ...save.rest
      .filter((row) => row.kind === "branch")
      .map((row) => [row.repo, row.name]),
  ]
    .filter(([, branch]) => branch && !NO_WORK.test(branch))
    .map(([repo, branch]) => `${repo}:${branch}`)

/** Groups of saves that are one piece of work: the same branch, or one took over the other. */
function together(saves, claims) {
  const groups = new Map(saves.map((save) => [save.session, [save]]))
  const join = (a, b) => {
    const [one, two] = [groups.get(a), groups.get(b)]
    if (!one || !two || one === two) return
    one.push(...two)
    for (const save of two) groups.set(save.session, one)
  }
  const byBranch = new Map()
  for (const save of saves)
    for (const key of branchesOf(save)) {
      if (byBranch.has(key)) join(byBranch.get(key), save.session)
      else byBranch.set(key, save.session)
    }
  for (const claim of claims) {
    const holder = saves.find((save) => save.session === claim.session)
    if (claim.state === "taken" && holder?.activeAt >= claim.at)
      join(claim.session, claim.lane)
  }
  return [...new Set(groups.values())].map((group) => group.sort(newer))
}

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
      saves: [],
      pulls: [],
      notes: old.flatMap((l) => l.notes),
      branches: old.flatMap((l) => l.branches),
      copies: old.flatMap((l) => l.copies),
    },
  ]
}

export const keysOf = (l) => [
  ...l.saves.map((save) => `session:${save.session}`),
  ...l.pulls.map((pull) => `pull:${pull.repo}:${pull.number}`),
  ...l.notes.map((note) => `note:${note.name}`),
  ...l.branches.map((branch) => `branch:${branch.repo}:${branch.name}`),
  ...l.copies.map((copy) => `copy:${copy.ref}`),
]

/**
 * Puts all facts together. Pure: `now` and everything read are arguments.
 * `lanes`, `issues` that are ready, and `aside`: open pull requests that a session was done
 * with, and that did not change since.
 */
export function lanesOf(facts, now) {
  const { repositories, claims, notes, copies } = facts
  const claimOf = (id) => claims.find((claim) => claim.lane === id)
  const settledBy = (key, changedAt) =>
    claims.find(
      (claim) =>
        claim.state === "done" &&
        claim.keys.includes(key) &&
        Date.parse(claim.at) >= changedAt
    )
  /** The session that holds a claim. It loses it when it is quiet, or has no usage left. */
  const holderOf = (id) => {
    const claim = claimOf(id)
    if (claim?.state !== "taken") return null
    const save = facts.saves.find((one) => one.session === claim.session)
    if (save?.state === "limit" && save.activeAt >= claim.at) return null
    const last = Math.max(
      Date.parse(claim.at),
      Date.parse(save?.activeAt ?? claim.at)
    )
    return now - last < QUIET ? claim.session : null
  }

  const lanes = []
  const byBranch = new Map()
  const lane = (id, fields) => {
    const made = {
      ...{ id, changedAt: 0, saves: [], pulls: [] },
      ...{ notes: [], branches: [], copies: [], ...fields },
    }
    lanes.push(made)
    return made
  }

  // Sessions first: each takes the branches of its folders with it.
  const saves = shared([...facts.saves].sort(newer)).filter((save) => {
    const at = Date.parse(save.activeAt)
    if (settledBy(`session:${save.session}`, at)) return false
    // The turn is over and GitHub has everything: what is open has a pull request.
    const over =
      save.state === "waiting" &&
      workOf(save).length === 0 &&
      save.problems.length === 0
    return !over || now - at < QUIET
  })
  for (const group of together(saves, claims)) {
    const made = lane(group[0].session, {
      kind: "session",
      title: group[0].title,
      changedAt: Date.parse(group[0].activeAt),
      saves: group,
    })
    for (const key of group.flatMap(branchesOf)) byBranch.set(key, made)
  }

  const aside = []
  for (const { repo, pulls, branches } of repositories) {
    const add = (list, part, name, id, kind) => {
      const key = `${repo}:${name}`
      const made =
        byBranch.get(key) ?? lane(`${repo}-${id}`, { kind, title: part.title })
      made.changedAt = Math.max(made.changedAt, part.changedAt)
      made[list].push({ repo, ...part })
      byBranch.set(key, made)
    }
    for (const pull of pulls) {
      const by = settledBy(`pull:${repo}:${pull.number}`, pull.changedAt)
      if (by) aside.push({ repo, ...pull, word: by.text })
      else add("pulls", pull, pull.branch, pull.number, "pull request")
    }
    for (const branch of branches)
      if (!settledBy(`branch:${repo}:${branch.name}`, branch.changedAt))
        add("branches", branch, branch.name, safe(branch.name), "branch")
  }

  const merged = repositories.flatMap(({ repo, merged: some }) =>
    some.map((branch) => ({ repo, branch }))
  )
  for (const note of notes) {
    if (ENDED.test(note.status) || now - note.changedAt > 14 * DAY) continue
    if (settledBy(`note:${note.name}`, note.changedAt)) continue
    // Its head says whose it is. Below that a note names other sessions too.
    const [head] = note.text.split("\n## ")
    const top = note.where || head.slice(0, 2000)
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
        })
      )
    const made =
      lanes.find((l) => l.saves.some((s) => head.includes(s.session))) ??
      byBranch.get(key || `${after?.repo}:${after?.branch}`) ??
      lane(`note-${safe(note.name)}`, {
        kind: "note",
        title: `${note.name}: ${note.status || "no status"}`,
      })
    made.changedAt = Math.max(made.changedAt, note.changedAt)
    made.notes.push(note)
  }
  for (const copy of copies) {
    if (settledBy(`copy:${copy.ref}`, 0)) continue
    const made =
      byBranch.get(`${copy.repo}:${copy.branch}`) ??
      lane(`copy-${safe(copy.ref.slice("refs/wip/".length))}`, {
        kind: "copy",
        title: `Files on the owner's computer in ${copy.folder}`,
      })
    made.copies.push(copy)
  }

  return {
    aside,
    lanes: gather(lanes, now).map((l) => {
      const holder = [l.id, ...l.saves.map((save) => save.session)]
        .map(holderOf)
        .find(Boolean)
      // An account without usage left does not come back within 20 minutes.
      const moving =
        l.saves[0]?.state === "limit"
          ? l.saves.some(
              (save) =>
                save.state !== "limit" &&
                now - Date.parse(save.activeAt) < QUIET
            )
          : now - l.changedAt < QUIET
      const claim = claimOf(l.id)
      return {
        ...l,
        busy: holder
          ? `${holder} took it`
          : moving
            ? `something changed ${ago(l.changedAt, now)}`
            : null,
        lastWord: claim?.state === "free" ? claim.text : undefined,
      }
    }),
    issues: repositories
      .flatMap(({ repo, issues }) =>
        issues.map((issue) => ({
          ...{ repo, ...issue, id: `${repo}-issue-${issue.number}` },
          key: `issue:${repo}:${issue.number}`,
        }))
      )
      .filter(({ key, changedAt }) => !settledBy(key, changedAt))
      .map((issue) => ({ ...issue, holder: holderOf(issue.id) })),
  }
}

/** Every claim: [{ lane, commit, session, state, at, text, keys }]. */
export const claimsIn = async (store) =>
  (
    await Promise.all(
      (await store.names("claims")).map(async ({ name, commit }) => {
        const claim = await store.json(commit, "claim.json")
        return claim && { keys: [], ...claim, lane: name, commit }
      })
    )
  ).filter(Boolean)

/** Everything that is open, read from GitHub now. `read` is swapped in tests. */
export async function open(store, now, read = readRepository) {
  await store.fetch()
  const problems = []
  const [repositories, { notes, copies }, saves, claims] = await Promise.all([
    Promise.all(
      REPOS.map((repo) =>
        read(repo).catch((error) => {
          problems.push(`${repo} could not be read: ${error.message}`)
          return {
            ...{ repo, pulls: [], merged: [], outside: [] },
            ...{ branches: [], issues: [] },
          }
        })
      )
    ),
    readNotes(store),
    store.names("saves").then((all) =>
      Promise.all(
        all.map(async ({ commit }) => {
          const save = await store.json(commit, "status.json")
          return save && { ...save, rest: save.rest ?? [], commit }
        })
      )
    ),
    claimsIn(store),
  ])
  return {
    now,
    problems,
    claims,
    ...lanesOf(
      { repositories, saves: saves.filter(Boolean), claims, notes, copies },
      now
    ),
    outside: repositories.flatMap(({ outside }) => outside),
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
export const partsOf = (l, now) => [
  ...l.saves.map(
    (save) =>
      `session ${save.session}, ${save.state}${save.state === "limit" ? " (its account has no usage left)" : ""}, last active ${ago(Date.parse(save.activeAt), now)}: ${workOf(save).length} folders, branches and stashes that only its save has.${save.problems.map((problem) => ` NOT SAVED: ${problem}`).join("")}`
  ),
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

export function list(state, json = false) {
  const { now, lanes, issues, aside, outside, owner, problems } = state
  const free = lanes
    .filter((l) => !l.busy)
    .sort(
      (a, b) =>
        ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) ||
        b.changedAt - a.changedAt
    )
  const busy = lanes.filter((l) => l.busy)
  const marked = issues.filter((issue) =>
    issue.labels.some((label) => /^status: (?:ready|in progress)$/.test(label))
  )
  const ready = marked.filter((issue) => !issue.holder)
  const taken = marked.filter((issue) => issue.holder)
  if (json)
    return JSON.stringify(
      {
        free: free.map((l) => ({
          ...{ id: l.id, kind: l.kind, title: l.title },
          ...{ parts: partsOf(l, now), lastWord: l.lastWord },
        })),
        busy: [
          ...busy.map((l) => ({ id: l.id, title: l.title, why: l.busy })),
          ...taken.map((i) => ({
            ...{ id: i.id, title: i.title, why: `${i.holder} took it` },
          })),
        ],
        ready: ready.map(({ id, title, url }) => ({ id, title, url })),
        ...{ aside, outside, owner, problems },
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
  const section = (title, rows) => [title, rows.join("\n") || "None."]
  return [
    `# Open work on ktrader, ${new Date(now).toISOString().slice(0, 16)} UTC`,
    ...problems.map((problem) => `**INCOMPLETE:** ${problem}`),
    ...section(
      `## Free: ${free.length}. Take one with \`node scripts/progress.mjs take <lane>\``,
      free.map(show)
    ),
    ...section(`## Busy: ${busy.length + taken.length}. Leave these alone`, [
      ...busy.map(show),
      ...taken.map(
        (i) => `- **${i.id}**: ${i.title}. BUSY: ${i.holder} took it`
      ),
    ]),
    ...section(
      `## Issues that are ready: ${ready.length}. For when no lane is free`,
      ready.map((i) => `- **${i.id}**: ${i.title}. ${i.url}`)
    ),
    ...section(
      `## Open pull requests that a session is done with: ${aside.length}. Something else has to happen first`,
      aside.map((p) => `- [${p.repo}#${p.number}](${p.url}): ${p.word}`)
    ),
    ...section(
      `## What notes ask of the owner: ${owner.length}. Some of it can be done by now`,
      owner.map(
        ({ note, asks }) =>
          `- ${note}: ${asks.replace(/\s+/g, " ").slice(0, 400)}`
      )
    ),
    ...(outside.length
      ? section(
          "## Pull requests of strangers. Only the owner decides on them",
          outside.map((p) => `- ${p.title}. ${p.url}`)
        )
      : []),
  ].join("\n\n")
}
