/**
 * Decision records (ADRs): makes them, lists them and checks them.
 *
 *   node scripts/adr.mjs new "Title of the decision"
 *   node scripts/adr.mjs supersede 7 "Title of the new decision"     (or 7,9)
 *   node scripts/adr.mjs list
 *   node scripts/adr.mjs check [the commit it will be merged into]
 *
 * A number is taken on GitHub before the file exists: it is the ref refs/adr/0007,
 * made with a push that GitHub refuses when the ref is already there. So two agents
 * can never hold the same number, whatever branch or computer they work on.
 * docs/adr/README.md says how to use this. Runs on plain Node 22: no install.
 */
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const FOLDER = "docs/adr"
const NAME = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/
const KEYS = [
  "status",
  "date",
  "decided-by",
  "supersedes",
  "superseded-by",
  "reservation",
]
const SECTIONS = ["Context", "Decision", "Options considered", "Consequences"]
const TRIES = 50

/** A problem the reader can act on. Shown without a stack. */
class Problem extends Error {}

const four = (number) => String(number).padStart(4, "0")

const git = (root, ...args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  }).trimEnd()

const why = (error) =>
  String(error?.stderr || error?.message || error)
    .trim()
    .split("\n")
    .slice(-3)
    .join(" ")

/** Splits a record into its fields and its text. Null when the top is not in order. */
export function parse(text) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)
  if (!match) return null
  const fields = {}
  for (const line of match[1].split("\n")) {
    const field = /^([a-z-]+): (.+)$/.exec(line)
    if (!field || field[1] in fields) return null
    fields[field[1]] = field[2].trim()
  }
  return { fields, body: match[2] }
}

/** "none", "0007" or "0007, 0009" as a list. Null when it is something else. */
function numbers(value) {
  if (value === "none") return []
  if (!/^\d{4}(, \d{4})*$/.test(value ?? "")) return null
  return value.split(", ")
}

/** The parts that never change once a record is on main. */
const frozen = (text) =>
  text
    .replace(/^status: .*$/m, "status:")
    .replace(/^superseded-by: .*$/m, "superseded-by:")

/**
 * Everything that is wrong. `here` and `base` map a file name to its text, `base` is
 * what main holds, and `taken` maps a number to the commit its ref on GitHub points at.
 */
export function problems({ here, base = new Map(), taken = new Map() }) {
  const found = []
  const records = new Map()

  for (const [name, text] of here) {
    if (name === "README.md") continue
    const say = (words) => found.push(`${FOLDER}/${name}: ${words}`)
    const number = NAME.exec(name)?.[1]
    if (!number) {
      say(
        'the name is not like 0007-short-title.md. Make records with: node scripts/adr.mjs new "Title"'
      )
      continue
    }
    if (records.has(number))
      say(
        `the number ${number} is used twice. Make the newer one again with: node scripts/adr.mjs new "Title"`
      )
    const record = parse(text)
    if (!record) {
      say("the fields between the two --- lines cannot be read.")
      continue
    }
    const { fields, body } = record
    records.set(number, { name, fields })
    if (KEYS.join() !== Object.keys(fields).join())
      say(
        `the fields must be exactly these, in this order: ${KEYS.join(", ")}.`
      )
    if (!["accepted", "superseded"].includes(fields.status))
      say('the status is "accepted" or "superseded".')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fields.date ?? ""))
      say("the date is not like 2026-12-29.")
    for (const key of ["supersedes", "superseded-by"])
      if (!numbers(fields[key]))
        say(`${key} is "none" or numbers like 0007, 0009.`)
    if (
      (fields.status === "superseded") !==
      (fields["superseded-by"] !== "none")
    )
      say(
        'superseded-by names a record when, and only when, the status is "superseded".'
      )
    if (!new RegExp(`^\\s*# ADR ${number}: \\S`).test(body))
      say(`the text must begin with "# ADR ${number}: " and the title.`)
    for (const section of SECTIONS)
      if (!new RegExp(`^## ${section}$`, "m").test(body))
        say(`the part "## ${section}" is missing.`)
    if (text.includes("TODO:")) say("a TODO of the template is still in it.")

    if (!base.has(name) && taken.get(number) !== fields.reservation)
      say(
        `the number ${number} was not reserved for this record. Do not pick a number yourself: node scripts/adr.mjs new "Title"`
      )
  }

  for (const [number, { name, fields }] of records) {
    const say = (words) => found.push(`${FOLDER}/${name}: ${words}`)
    for (const old of numbers(fields.supersedes) ?? []) {
      const other = records.get(old)
      if (!other) say(`it supersedes ${old}, which does not exist.`)
      else if (!numbers(other.fields["superseded-by"])?.includes(number))
        say(
          `it supersedes ${old}, but ${old} does not name it in superseded-by.`
        )
    }
    for (const next of numbers(fields["superseded-by"]) ?? []) {
      const other = records.get(next)
      if (!other) say(`it is superseded by ${next}, which does not exist.`)
      else if (!numbers(other.fields.supersedes)?.includes(number))
        say(
          `it is superseded by ${next}, but ${next} does not name it in supersedes.`
        )
    }
  }

  for (const [name, before] of base) {
    if (!NAME.test(name)) continue
    const say = (words) => found.push(`${FOLDER}/${name}: ${words}`)
    const now = here.get(name)
    if (now === undefined) {
      say("a record on main is never deleted or renamed. Supersede it instead.")
      continue
    }
    if (now === before) continue
    if (
      frozen(now) !== frozen(before) ||
      parse(before)?.fields.status !== "accepted" ||
      parse(now)?.fields.status !== "superseded"
    )
      say(
        `a record on main does not change, except when a new one supersedes it: node scripts/adr.mjs supersede ${Number(name.slice(0, 4))} "Title"`
      )
  }
  return found
}

/** The records in the working folder. */
function readHere(root) {
  const folder = join(root, FOLDER)
  if (!existsSync(folder)) return new Map()
  return new Map(
    readdirSync(folder)
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((name) => [name, readFileSync(join(folder, name), "utf8")])
  )
}

/** The records in a commit. */
function readAt(root, commit) {
  const names = git(root, "ls-tree", "--name-only", commit, `${FOLDER}/`)
  return new Map(
    names
      .split("\n")
      .filter((path) => path.endsWith(".md"))
      .map((path) => [
        path.slice(FOLDER.length + 1),
        `${git(root, "show", `${commit}:${path}`)}\n`,
      ])
  )
}

/** The numbers that are taken on GitHub, each with the commit of its ref. */
function readTaken(root) {
  let lines
  try {
    lines = git(root, "ls-remote", "origin", "refs/adr/*")
  } catch (error) {
    throw new Problem(`The taken numbers could not be read: ${why(error)}`)
  }
  return new Map(
    lines
      .split("\n")
      .map((line) => /^([0-9a-f]{40})\trefs\/adr\/(\d{4})$/.exec(line))
      .filter(Boolean)
      .map(([, commit, number]) => [number, commit])
  )
}

/** Makes the ref with a push. An existing ref is refused, also when another agent was faster. */
function pushRef(root, number, message) {
  const empty = execFileSync("git", ["mktree"], {
    cwd: root,
    encoding: "utf8",
    input: "",
  }).trim()
  const commit = git(root, "commit-tree", empty, "-m", message)
  const ref = `refs/adr/${number}`
  git(
    root,
    "push",
    "--quiet",
    `--force-with-lease=${ref}:`,
    "origin",
    `${commit}:${ref}`
  )
  return commit
}

/** The same through GitHub's API, for a computer where git may push only its own branch. */
function postRef(root, number, message) {
  const api = (path, ...fields) =>
    execFileSync(
      "gh",
      [
        "api",
        `repos/{owner}/{repo}/git/${path}`,
        ...fields.flatMap((field) => ["-f", field]),
        "--jq",
        ".sha // .object.sha",
      ],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    ).trim()
  const tree = git(root, "rev-parse", "origin/main^{tree}")
  const commit = api("commits", `message=${message}`, `tree=${tree}`)
  api("refs", `ref=refs/adr/${number}`, `sha=${commit}`)
  return commit
}

/** Takes the next free number on GitHub. Never guesses: without an answer it stops. */
export function reserve(root, title, ways = [pushRef, postRef]) {
  let branch = "no branch"
  try {
    branch = git(root, "symbolic-ref", "--short", "HEAD")
  } catch {
    // A checkout without a branch. The number is still good.
  }
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const used = [
      ...readTaken(root).keys(),
      ...[...readHere(root).keys()].map((name) => NAME.exec(name)?.[1] ?? "0"),
    ]
    const number = four(Math.max(0, ...used.map(Number)) + 1)
    // The random part keeps two reservations made in the same second apart.
    const message = `ADR ${number}: ${title}\n\nBranch: ${branch}\nReservation: ${randomUUID()}`
    const failures = []
    for (const way of ways) {
      try {
        return { number, reservation: way(root, number, message) }
      } catch (error) {
        failures.push(why(error))
        if (readTaken(root).has(number)) break
      }
    }
    if (!readTaken(root).has(number))
      throw new Problem(
        `No number could be reserved, so no record was made. Do not pick a number yourself. Ask an agent that may push to GitHub to run this. What went wrong: ${failures.join(" | ")}`
      )
  }
  throw new Problem(`Other agents were faster ${TRIES} times. Run it again.`)
}

const slug = (title) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    // Not longer than 60, and cut between two words.
    .replace(/^(.{1,60})(?:-.*)?$/, "$1")
    .slice(0, 60)

export const template = ({
  number,
  title,
  date,
  supersedes,
  reservation,
}) => `---
status: accepted
date: ${date}
decided-by: TODO: the owner, or the agent and its session
supersedes: ${supersedes.length ? supersedes.join(", ") : "none"}
superseded-by: none
reservation: ${reservation}
---

# ADR ${number}: ${title}

## Context

TODO: what made a decision necessary, and what limits it. Facts, not opinions.

## Decision

TODO: what is decided, in the present tense. Quote the owner where the words matter.

## Options considered

TODO: each option that was turned down, and why.

## Consequences

TODO: what becomes easier, what becomes harder, and what must now always hold.
`

/** Makes a record, and marks the ones it supersedes. Gives back the paths it wrote. */
export function create(root, title, supersedes = [], ways = undefined) {
  if (!slug(title ?? ""))
    throw new Problem(
      'Give the decision a title: node scripts/adr.mjs new "Title"'
    )
  // Looked at before a number is taken, so that a mistake costs none.
  const here = readHere(root)
  const old = supersedes.map((number) => {
    const name = [...here.keys()].find((one) => one.startsWith(`${number}-`))
    if (!name)
      throw new Problem(
        `There is no record ${number} here. Take in main first.`
      )
    const { status, "superseded-by": by } = parse(here.get(name))?.fields ?? {}
    if (status !== "accepted")
      throw new Problem(
        `Record ${number} is already superseded by ${by}. Supersede that one.`
      )
    return name
  })
  const { number, reservation } = reserve(root, title.trim(), ways)
  const folder = join(root, FOLDER)
  mkdirSync(folder, { recursive: true })
  const name = `${number}-${slug(title)}.md`
  const date = new Date().toLocaleDateString("sv-SE")
  writeFileSync(
    join(folder, name),
    template({ number, title: title.trim(), date, supersedes, reservation }),
    { flag: "wx" }
  )
  for (const one of old)
    writeFileSync(
      join(folder, one),
      here
        .get(one)
        .replace(/^status: .*$/m, "status: superseded")
        .replace(/^superseded-by: .*$/m, `superseded-by: ${number}`)
    )
  return [name, ...old].map((one) => `${FOLDER}/${one}`)
}

function list(root) {
  const here = readHere(root)
  const seen = new Set()
  for (const [name, text] of here) {
    const number = NAME.exec(name)?.[1]
    if (!number) continue
    seen.add(number)
    const { fields, body } = parse(text) ?? { fields: {}, body: "" }
    const title = /^# ADR \d{4}: (.+)$/m.exec(body)?.[1] ?? name
    const by =
      fields.status === "superseded" ? ` by ${fields["superseded-by"]}` : ""
    console.log(`${number}  ${fields.status}${by}  ${fields.date}  ${title}`)
  }
  for (const number of readTaken(root).keys())
    if (!seen.has(number))
      console.log(`${number}  reserved, and not on this branch`)
}

export function check(root, commit) {
  return problems({
    here: readHere(root),
    base: commit ? readAt(root, commit) : readHere(root),
    taken: commit ? readTaken(root) : new Map(),
  })
}

function main([command, ...rest]) {
  const root = git(process.cwd(), "rev-parse", "--show-toplevel")
  if (command === "new" && rest.length === 1) {
    for (const path of create(root, rest[0])) console.log(path)
  } else if (command === "supersede" && rest.length === 2) {
    if (!/^\d{1,4}(,\d{1,4})*$/.test(rest[0]))
      throw new Problem("Name the records to supersede like 7 or 7,9.")
    const old = [...new Set(rest[0].split(",").map(four))]
    for (const path of create(root, rest[1], old)) console.log(path)
  } else if (command === "list" && rest.length === 0) {
    list(root)
  } else if (command === "check" && rest.length <= 1) {
    const found = check(root, rest[0])
    for (const one of found) console.error(one)
    if (found.length) process.exitCode = 1
    else console.log("The decision records are in order.")
  } else {
    throw new Problem(
      'Use: new "Title" | supersede 7 "Title" | list | check [commit]'
    )
  }
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    if (!(error instanceof Problem)) throw error
    console.error(error.message)
    process.exitCode = 1
  }
}
