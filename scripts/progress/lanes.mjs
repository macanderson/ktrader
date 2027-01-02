/**
 * All open work on ktrader as lanes. Pure: list.mjs reads the facts, take.mjs takes a lane.
 *
 * A lane is work that one session finishes: a saved session with everything it had open,
 * else a pull request, else a note, else a branch, else a copy of a folder on the owner's
 * computer. Work that belongs together is one lane, so two sessions never share a branch.
 *
 *   busy   somebody works on it: something changed in the last 20 minutes, or it is claimed
 *   free   take it
 *
 * Notes, branches and copies that nobody touched for a day are one lane, "leftovers".
 *
 * What a session does in the folders of a lane that it took belongs to that lane and not to
 * the session. So a save has several parts: its own, and "<session>@<lane>" for each lane.
 *
 * Everything in a lane has a key and a version, which changes when there is new work in it:
 * "session:<part>", "pull:<repo>:<number>", "note:<name>", "branch:<repo>:<name>",
 * "copy:<ref>", "issue:<repo>:<number>". A claim holds { key: version } twice: in `keys` what
 * its session has seen, and in `settled` what is done for good. `done` settles what was seen.
 */
import { NO_WORK } from "./facts.mjs"
import { hash } from "./machine.mjs"
import { lackingIn } from "./record.mjs"

const QUIET = 20 * 60_000
const DAY = 24 * 3600_000
const ENDED = /^(?:done|finished|merged|replaced|closed|handed over)\b/i

/** For the name of a lane, a folder or a branch. "a/b" and "a-b" stay two names. */
export const safe = (text) =>
  text.replaceAll("/", "+").replace(/[^\w.+-]+/g, "-")
/** What only the save has: folders, branches that no folder shows, and stashes. */
export const workOf = (save) =>
  [...save.folders, ...save.rest].filter((row) => row.bundle)
/** Whether a text names a branch whole: "claude/a" is not in "claude/a-b" or in "x/claude/a". */
const names = (text, branch) =>
  new RegExp(
    `(?:^|[^\\w./+-]|\\b(?:origin|tree)/)${branch.replace(/[^\w/]/g, "\\$&")}(?![\\w/+-]|\\.\\w)`
  ).test(text)
const activeAt = (save) => Date.parse(save.activeAt)
const newer = (a, b) => activeAt(b) - activeAt(a)

/**
 * On a person's computer several sessions can save the same folder or branch. It belongs to
 * the one that worked in it, and among those to the one that was active last. `saves` are
 * sorted, the newest first.
 */
function shared(saves) {
  const at = (save) =>
    save.machine === "cloud" ? save.session : (save.machineId ?? save.machine)
  /** The name of a row first. A folder has its branch too, but only for the rest of others. */
  const namesOf = (save, row) => {
    const name = (...of) => [at(save), ...of].join("\n")
    if (row.kind === "stash") return [name(row.clone, row.commit)]
    if (!row.path) return [name(row.clone, "branch", row.name)]
    return [
      name(row.path, row.branch ?? ""),
      name(row.clone, "branch", row.branch ?? ""),
    ]
  }
  const has = new Map() // name: the session that has it
  for (const own of [true, false])
    for (const save of saves)
      for (const row of [...save.folders, ...save.rest])
        if ((row.own ?? true) === own)
          for (const name of namesOf(save, row))
            if (!has.has(name)) has.set(name, save.session)
  return saves.map((save) => {
    const its = (row) => has.get(namesOf(save, row)[0]) === save.session
    return {
      ...save,
      folders: save.folders.filter(its),
      rest: save.rest.filter(its),
    }
  })
}

/** Its own part first, without the rows of the lanes it took, and then one for each lane. */
function partsOfSave(save) {
  const rows = [...save.folders, ...save.rest]
  const lanes = new Set(rows.map((row) => row.lane).filter(Boolean))
  const only = (lane) => ({
    folders: save.folders.filter((row) => row.lane === lane),
    rest: save.rest.filter((row) => row.lane === lane),
  })
  return [
    { ...save, ...only(undefined), id: save.session },
    ...[...lanes].map((lane) => ({
      ...{ ...save, ...only(lane), id: `${save.session}@${lane}`, lane },
      ...{ problems: [], leftOut: [] },
    })),
  ]
}

const branchesOf = (part) =>
  [
    ...part.folders.map((row) => [row.repo, row.branch]),
    ...part.rest
      .filter((row) => row.kind === "branch")
      .map((row) => [row.repo, row.name]),
  ]
    .filter(([, branch]) => branch && !NO_WORK.test(branch))
    .map(([repo, branch]) => `${repo}:${branch}`)

/** The version of a part of a save: its work, and what the owner asked its session last. */
const versionOf = (part) =>
  hash([
    workOf(part)
      .map((row) => row.commit)
      .sort(),
    part.lane ? null : (part.askedAt ?? null),
  ])

/** { key: version } of all that is in a lane. */
export const keysOf = (l) =>
  Object.fromEntries([
    ...l.saves.map((part) => [`session:${part.id}`, versionOf(part)]),
    ...l.pulls.map((pull) => [`pull:${pull.repo}:${pull.number}`, pull.head]),
    ...l.notes.map((note) => [`note:${note.name}`, hash(note.text)]),
    ...l.branches.map((b) => [`branch:${b.repo}:${b.name}`, b.sha]),
    ...l.copies.map((copy) => [`copy:${copy.ref}`, copy.sha]),
  ])

/**
 * Groups of parts that are one piece of work: the same lane, the same branch, or one session
 * that took over from another. `apart` says which parts wait for their own session.
 */
function together(parts, claims, apart) {
  const groups = new Map(parts.map((part) => [part.id, [part]]))
  const join = (a, b) => {
    const [one, two] = [groups.get(a), groups.get(b)]
    if (!one || !two || one === two) return
    one.push(...two)
    for (const part of two) groups.set(part.id, one)
  }
  const first = new Map()
  const joinBy = (key, part) => {
    if (first.has(key)) join(first.get(key), part.id)
    else first.set(key, part.id)
  }
  for (const part of parts) {
    if (part.lane) {
      joinBy(`lane ${part.lane}`, part)
      join(part.lane, part.id)
    }
    if (apart(part)) continue
    if (part.of) join(part.of, part.id)
    for (const key of branchesOf(part)) joinBy(key, part)
  }
  // Its own work belongs to the lane that it took, unless it has several of them.
  for (const { id, lane, session, activeAt: at } of parts) {
    const its = claims.filter(
      (claim) => claim.state === "taken" && claim.session === session
    )
    if (!lane && its.length === 1 && at >= its[0].at) {
      join(its[0].lane, id)
      const part = parts.find((one) => one.lane === its[0].lane)
      if (part) join(part.id, id)
    }
  }
  return [...new Set(groups.values())].map((group) => group.sort(newer))
}

/**
 * Makes one lane of all notes, branches and copies that nobody touched for a day. What a
 * session holds stays a lane of its own, or another one could take it with the rest.
 */
function gather(lanes, now, holderOf) {
  const old = lanes.filter(
    (l) =>
      /^(?:note|branch|copy)$/.test(l.kind) &&
      l.pulls.length === 0 &&
      now - l.changedAt > DAY &&
      !holderOf(l.id)
  )
  const before = lanes.find((l) => l.id === "leftovers")
  if (old.length < 2 && !before) return lanes
  const all = [...old, ...(before ? [before] : [])]
  return [
    ...lanes.filter((l) => !all.includes(l)),
    {
      id: "leftovers",
      kind: "leftovers",
      title: `${old.length} old notes, branches and copies: which of them still hold work that main lacks?`,
      changedAt: Math.max(0, ...all.map((l) => l.changedAt)),
      saves: before?.saves ?? [],
      pulls: before?.pulls ?? [],
      notes: all.flatMap((l) => l.notes),
      branches: all.flatMap((l) => l.branches),
      copies: all.flatMap((l) => l.copies),
    },
  ]
}

/**
 * Puts all facts together: `now` and everything read are arguments. Returns `lanes`, `issues`,
 * and `aside`: open pull requests that a session was done with, and that did not change since.
 */
export function lanesOf(facts, now) {
  const { repositories, claims, notes, copies } = facts
  const claimOf = (id) => claims.find((claim) => claim.lane === id)
  const settledBy = (key, version) =>
    claims.find(
      ({ settled }) => version !== undefined && settled?.[key] === version
    )
  const works = (session) => {
    const save = facts.saves.find((one) => one.session === session)
    return save && save.state !== "limit" && now - activeAt(save) < QUIET
  }
  /** The session that holds a claim. It loses it when it is quiet, or has no usage left. */
  const holderOf = (id) => {
    const claim = claimOf(id)
    if (claim?.state !== "taken") return null
    const save = facts.saves.find((one) => one.session === claim.session)
    if (save?.state === "limit" && save.activeAt >= claim.at) return null
    const last = Math.max(Date.parse(claim.at), save ? activeAt(save) : 0)
    return now - last < QUIET ? claim.session : null
  }

  const lanes = new Map()
  const byBranch = new Map()
  const lane = (id, fields) => {
    if (!lanes.has(id))
      lanes.set(id, {
        ...{ id, changedAt: 0, saves: [], pulls: [] },
        ...{ notes: [], branches: [], copies: [], ...fields },
      })
    return lanes.get(id)
  }

  // Sessions first: each takes the branches of its folders with it.
  const parts = shared([...facts.saves].sort(newer))
    .flatMap(partsOfSave)
    .filter((part) => {
      if (settledBy(`session:${part.id}`, versionOf(part))) return false
      if (part.lane) return workOf(part).length > 0
      // The turn is over and GitHub has everything: what is open has a pull request.
      const over =
        part.state === "waiting" &&
        workOf(part).length === 0 &&
        part.problems.length === 0 &&
        lackingIn(part).length === 0
      return !over || now - activeAt(part) < QUIET
    })
  // What a session had on a machine that is gone waits for that session while it works.
  const apart = (part) => Boolean(part.of && works(part.of))
  for (const group of together(parts, claims, apart)) {
    // The lane keeps its name, whoever has worked on it.
    const id =
      group.find((part) => part.lane)?.lane ??
      group.find(({ id: own }) => claimOf(own) && !claimOf(own).partOf)?.id ??
      group[0].id
    const root =
      group.find((part) => part.id === id) ?? group.find((part) => !part.lane)
    const made = lane(id, {
      kind: "session",
      title: claimOf(id)?.title ?? (root ?? group[0]).title,
      changedAt: activeAt(group[0]),
      saves: group,
    })
    for (const key of group.flatMap(branchesOf))
      if (!byBranch.has(key)) byBranch.set(key, made)
  }

  const aside = []
  const changed = new Map() // lane: when something in it changed that is not a save
  const touch = (made, at) => {
    changed.set(made.id, Math.max(changed.get(made.id) ?? 0, at))
    made.changedAt = Math.max(made.changedAt, at)
  }
  for (const { repo, pulls, branches } of repositories) {
    const add = (list, part, name, id, kind) => {
      const key = `${repo}:${name}`
      const made = byBranch.get(key) ?? lane(id, { kind, title: part.title })
      touch(made, part.changedAt)
      made[list].push({ repo, ...part })
      byBranch.set(key, made)
    }
    for (const pull of pulls) {
      const by = settledBy(`pull:${repo}:${pull.number}`, pull.head)
      const id = `pull-${repo}-${pull.number}`
      if (by) aside.push({ repo, ...pull, word: by.text })
      else add("pulls", pull, pull.branch, id, "pull request")
    }
    for (const branch of branches) {
      const id = `branch-${safe(`${repo}/${branch.name}`)}`
      if (!settledBy(`branch:${repo}:${branch.name}`, branch.sha))
        add("branches", branch, branch.name, id, "branch")
    }
  }

  const merged = repositories.flatMap(({ repo, merged: some }) =>
    some.map((branch) => ({ repo, branch }))
  )
  for (const note of notes) {
    if (ENDED.test(note.status) || now - note.changedAt > 14 * DAY) continue
    if (settledBy(`note:${note.name}`, hash(note.text))) continue
    // Its head says whose it is. Below that a note names other sessions too.
    const [head] = note.text.split("\n## ")
    const top = note.where || head.slice(0, 2000)
    const key = [...byBranch.keys()].find((branch) =>
      names(top, branch.slice(branch.indexOf(":") + 1))
    )
    // A branch that is on main already: its notes can still name work that is left.
    const after = !key && merged.find(({ branch }) => names(note.where, branch))
    const ofSession = [...lanes.values()].find((l) =>
      l.saves.some((part) => !part.lane && head.includes(part.session))
    )
    // Only for a note that goes there: a lane without anything in it cannot be finished.
    if (!ofSession && after && !byBranch.has(`${after.repo}:${after.branch}`))
      byBranch.set(
        `${after.repo}:${after.branch}`,
        lane(`after-${safe(`${after.repo}/${after.branch}`)}`, {
          kind: "note",
          title: `${after.branch} is merged. Which work that its notes name is still open?`,
        })
      )
    const made =
      ofSession ??
      byBranch.get(key || `${after?.repo}:${after?.branch}`) ??
      lane(`note-${safe(note.name)}`, {
        kind: "note",
        title: `${note.name}: ${note.status || "no status"}`,
      })
    touch(made, note.changedAt)
    made.notes.push(note)
  }
  for (const copy of copies) {
    if (settledBy(`copy:${copy.ref}`, copy.sha)) continue
    const made =
      byBranch.get(`${copy.repo}:${copy.branch}`) ??
      lane(`copy-${safe(copy.ref.slice("refs/wip/".length))}`, {
        kind: "copy",
        title: `Files on the owner's computer in ${copy.folder}`,
      })
    made.copies.push(copy)
  }

  const busyOf = (l) => {
    const claim = claimOf(l.id)
    const holder = [
      l.id,
      ...l.saves.filter((part) => !part.lane).map((part) => part.session),
    ]
      .map(holderOf)
      .find(Boolean)
    if (holder) return `${holder} took it`
    if (l.saves.length && l.saves.every(apart))
      return `${l.saves[0].of} is at work, and has it from another machine`
    // Who gave it back can still work on something else.
    const given = claim?.state === "free" ? claim : null
    const others = l.saves.filter((part) => part.session !== given?.session)
    // An account without usage left does not come back within 20 minutes.
    const out = l.saves[0]?.state === "limit"
    const last = Math.max(
      out ? 0 : (changed.get(l.id) ?? 0),
      ...others.filter(({ state }) => !out || state !== "limit").map(activeAt)
    )
    return last > Date.parse(given?.at ?? 0) && now - last < QUIET
      ? `something changed ${Math.round((now - last) / 60_000)} minutes ago`
      : null
  }
  const ready = gather([...lanes.values()], now, holderOf)
  return {
    aside,
    lanes: ready.map((l) => {
      const claim = claimOf(l.id)
      return {
        ...l,
        busy: busyOf(l),
        // Only this session may take it although it is busy.
        waitsFor: l.saves.every(apart) ? l.saves[0]?.of : undefined,
        lastWord: claim?.state === "free" ? claim.text : undefined,
      }
    }),
    issues: repositories
      .flatMap(({ repo, issues }) =>
        issues.map((issue) => ({
          ...{ repo, ...issue, id: `issue-${repo}-${issue.number}` },
          key: `issue:${repo}:${issue.number}`,
          version: String(issue.changedAt),
        }))
      )
      .filter(({ key, version }) => !settledBy(key, version))
      .map((issue) => ({ ...issue, holder: holderOf(issue.id) })),
  }
}
