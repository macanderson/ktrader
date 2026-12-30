/** Reads all open work from GitHub, puts it into lanes, and shows them. */
import { REPOS, readNotes, readRepository } from "./facts.mjs"
import { lanesOf, workOf } from "./lanes.mjs"
import { lackingIn } from "./record.mjs"

const DAY = 24 * 3600_000

const ago = (time, now) => {
  if (!time) return "not known"
  const minutes = Math.round((now - time) / 60_000)
  if (minutes < 120) return `${minutes} minutes ago`
  if (minutes < 2880) return `${Math.round(minutes / 60)} hours ago`
  return `${Math.round(minutes / 1440)} days ago`
}

/** Every claim: [{ lane, commit, session, state, at, title, text, keys, settled, partOf }]. */
export const claimsIn = async (store) =>
  (
    await Promise.all(
      (await store.names("claims")).map(async ({ name, commit }) => {
        const claim = await store.json(commit, "claim.json")
        const none = { keys: {}, settled: {} }
        return claim && { ...none, ...claim, lane: name, commit }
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
          return save && { rest: [], leftOut: [], ...save, commit }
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
  ...l.saves.map((part) =>
    [
      `session ${part.session}, ${part.state}${part.state === "limit" ? " (its account has no usage left)" : ""}, last active ${ago(Date.parse(part.activeAt), now)}:`,
      `${workOf(part).length} folders, branches and stashes that only its save has.`,
      ...[...part.problems, ...lackingIn(part)].map(
        (what) => `NOT SAVED: ${what}.`
      ),
    ].join(" ")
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
  const { now, lanes, aside, outside, owner, problems } = state
  const free = lanes
    .filter((l) => !l.busy)
    .sort(
      (a, b) =>
        ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) ||
        b.changedAt - a.changedAt
    )
  const busy = lanes.filter((l) => l.busy)
  // An issue that somebody began on is a lane of its own by then.
  const marked = state.issues.filter(
    (issue) =>
      !lanes.some((l) => l.id === issue.id) &&
      issue.labels.some((label) =>
        /^status: (?:ready|in progress)$/.test(label)
      )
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
