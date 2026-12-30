/**
 * git for scripts/progress.mjs: runs it, finds the ktrader folders of this machine,
 * and packs what GitHub does not have of a folder into one bundle.
 *
 * Nothing in a folder changes: no file, no index, no ref, and no object.
 */
import { execFile } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

/** The three repositories, by the address of a remote. A path works too: tests use one. */
const OURS = /macanderson\/(ktrader(?:-data|-contracts)?)(?:\.git)?\/?$/
const NOT_ENTERED = new Set([
  ".git",
  "node_modules",
  ".venv",
  ".next",
  ".turbo",
  ".pnpm-store",
  "__pycache__",
])
/** New files that no save holds, as a .gitignore: ktrader-data has none of its own. */
const NEVER = `.env*
!.env.example
*.pem
*.key
*.p8
*.p12
.npmrc
.netrc
.pgpass
id_rsa
id_ed25519
credentials.json
node_modules/
.venv/
__pycache__/
.DS_Store
`
/** Text that only a real key has: nobody reads a file before this program uploads it. */
export const KEY =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bgh[pousr]_\w{36}|\bgithub_pat_\w{40}|\bAKIA[0-9A-Z]{16}\b|\b[rs]k_(?:live|test)_\w{20}|\bsk-ant-[\w-]{20}|\bvercel_blob_rw_\w{20}|postgres(?:ql)?:\/\/[^\s:]+:[^\s@]+@[^\s/]+|\beyJ[\w-]{20,}\.eyJ[\w-]{20,}\.[\w-]{20,}/g
const FILE_LIMIT = 10_000_000
/** Of all changed files of a folder together, and of its bundle. */
const ALL_LIMIT = 60_000_000
const BUNDLE_LIMIT = 40_000_000

const environment = {
  ...process.env,
  GIT_TERMINAL_PROMPT: "0",
  GH_PROMPT_DISABLED: "1",
  // The lock of the index belongs to the session that works in the folder.
  GIT_OPTIONAL_LOCKS: "0",
  GIT_AUTHOR_NAME: "ktrader progress",
  GIT_AUTHOR_EMAIL: "progress@ktrader.invalid",
  GIT_COMMITTER_NAME: "ktrader progress",
  GIT_COMMITTER_EMAIL: "progress@ktrader.invalid",
}

/** Runs a program and gives its output as bytes. Never waits for a password or for ever. */
export const bytes = (
  cwd,
  program,
  args,
  { input, env = {}, wait = 60_000 } = {}
) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      program,
      args,
      {
        cwd,
        encoding: "buffer",
        timeout: wait,
        killSignal: "SIGKILL",
        maxBuffer: 256 * 1024 * 1024,
        env: { ...environment, ...env },
      },
      (error, out, err) => {
        if (!error) return resolve(out)
        const text = String(err).trim().split("\n").slice(-4).join(" ")
        const late = error.killed ? `no end after ${wait / 1000} seconds. ` : ""
        reject(
          new Error(`${program} ${args[0]}: ${late}${text || error.message}`)
        )
      }
    )
    child.stdin.on("error", () => {}) // the program ended before it read all
    child.stdin.end(input ?? "")
  })

export const run = async (...args) => (await bytes(...args)).toString("utf8")

export const git = async (cwd, args, options) =>
  (await run(cwd, "git", args, options)).trimEnd()

const lines = (text) => text.split("\n").filter(Boolean)
const parts = (text) => text.split("\0").filter(Boolean)
const attempt = async (promise, otherwise = "") =>
  promise.catch(() => otherwise)

/** "ktrader", "ktrader-data", "ktrader-contracts", or null for another project. */
export async function repositoryOf(folder) {
  const urls = await attempt(
    git(folder, ["config", "--get-regexp", "^remote\\..*\\.url$"])
  )
  const sorted = lines(urls).sort(
    (a, b) => b.startsWith("remote.origin.") - a.startsWith("remote.origin.")
  )
  for (const line of sorted) {
    const match = OURS.exec(line.slice(line.indexOf(" ") + 1))
    if (match) return match[1]
  }
  return null
}

function clonesBelow(folder, depth, found) {
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return // removed a moment ago, or not readable for us
  }
  if (entries.some((entry) => entry.name === ".git")) found.add(folder)
  if (depth === 0) return
  for (const entry of entries)
    if (entry.isDirectory() && !NOT_ENTERED.has(entry.name))
      clonesBelow(join(folder, entry.name), depth - 1, found)
}

/**
 * Every ktrader folder: [{ path, repo }]. `roots` is [[folder, how deep], ...]. `folders`
 * are paths that are known already. Worktrees of a clone are found wherever they lie.
 */
export async function findFolders(roots, folders = []) {
  const found = new Set()
  for (const [root, depth] of roots) clonesBelow(root, depth, found)
  for (const folder of folders) {
    const top = await attempt(git(folder, ["rev-parse", "--show-toplevel"]))
    if (top) found.add(top)
  }
  const result = new Map()
  for (const path of found) {
    const repo = await repositoryOf(path)
    if (!repo) continue
    // A folder on a person's computer counts only when the session works in it.
    const list = roots.length
      ? await attempt(git(path, ["worktree", "list", "--porcelain", "-z"]))
      : ""
    for (const place of [
      path,
      ...parts(list)
        .filter((part) => part.startsWith("worktree "))
        .map((part) => part.slice("worktree ".length)),
    ])
      if (existsSync(join(place, ".git")))
        result.set(realpathSync(place), { path: realpathSync(place), repo })
  }
  return [...result.values()].sort((a, b) => a.path.localeCompare(b.path))
}

const keysIn = (text) => new Set(text.match(KEY) ?? [])

/** The contents of blobs, by their id. */
async function blobs(folder, ids, env) {
  const all = new Map()
  if (ids.length === 0) return all
  const input = `${ids.join("\n")}\n`
  const out = await bytes(folder, "git", ["cat-file", "--batch"], {
    env,
    input,
  })
  for (let at = 0; at < out.length;) {
    const end = out.indexOf(10, at)
    const [id, , size] = out.toString("latin1", at, end).split(" ")
    const length = Number(size) || 0
    all.set(id, out.toString("latin1", end + 1, end + 1 + length))
    at = end + 1 + length + 1
  }
  return all
}

/**
 * The tree of the index in `env`, without what a save may not hold: files that are too
 * large, and files with a key that `base` does not have in them. A key that is there
 * already is made up, for a test. What is left out stays as in `base`.
 */
async function treeOn(folder, env, base, leftOut) {
  const raw = parts(
    await git(
      folder,
      ["diff-index", "--cached", "--raw", "-z", "--no-renames", base],
      { env }
    )
  )
  const entries = []
  for (let at = 0; at < raw.length; at += 2) {
    const [mode, newMode, id, newId] = raw[at].slice(1).split(" ")
    if (newMode !== "000000" && newMode !== "160000")
      entries.push({ file: raw[at + 1], mode, id, newId })
  }
  const asked = await git(folder, ["cat-file", "--batch-check=%(objectsize)"], {
    env,
    input: entries.map((entry) => `${entry.newId}\n`).join(""),
  })
  lines(asked).forEach((size, index) => (entries[index].size = Number(size)))
  let total = 0
  const small = []
  const back = []
  for (const entry of entries.sort((a, b) => a.size - b.size)) {
    total += entry.size
    if (entry.size <= FILE_LIMIT && total <= ALL_LIMIT) small.push(entry)
    else back.push([entry, "too large"])
  }
  const now = await blobs(folder, [...new Set(small.map((e) => e.newId))], env)
  for (const entry of small) {
    const keys = keysIn(now.get(entry.newId) ?? "")
    if (keys.size === 0) continue
    const old = /^0+$/.test(entry.id)
      ? new Set()
      : keysIn((await blobs(folder, [entry.id], env)).get(entry.id) ?? "")
    if ([...keys].some((key) => !old.has(key)))
      back.push([entry, "has a key in it"])
  }
  for (const [entry, reason] of back) leftOut.push(`${entry.file} (${reason})`)
  if (back.length)
    await git(folder, ["update-index", "-z", "--index-info"], {
      env,
      input: back.map(([e]) => `${e.mode} ${e.id}\t${e.file}\0`).join(""),
    })
  return git(folder, ["write-tree"], { env })
}

/**
 * A bundle that `git fetch <file> refs/heads/save` reads. By hand: git makes one only of
 * refs. Not compressed, so that git stores of the next save only what is new.
 */
async function bundleOf(folder, commit, known, env) {
  const list = await git(folder, ["rev-list", "--boundary", commit, ...known], {
    env,
  })
  const needs = lines(list)
    .filter((line) => line.startsWith("-"))
    .map((line) => line.slice(1))
  const pack = await bytes(
    folder,
    "git",
    [
      ...["-c", "pack.compression=0", "-c", "pack.threads=1"],
      ...["pack-objects", "--revs", "--thin", "--delta-base-offset"],
      ...["--no-reuse-object", "--stdout", "-q"],
    ],
    { env, input: `${[commit, ...needs.map((sha) => `^${sha}`)].join("\n")}\n` }
  )
  const head = `# v2 git bundle\n${needs.map((sha) => `-${sha} \n`).join("")}${commit} refs/heads/save\n\n`
  return { needs, bundle: Buffer.concat([Buffer.from(head), pack]) }
}

/**
 * One folder: what a save says about it, and `bundle`, the bytes of all work that GitHub
 * does not have: unpushed commits, and on top one commit with every changed and new file.
 * `bundle` is null when GitHub has everything.
 */
export async function lookAt({ path, repo }) {
  const temp = mkdtempSync(join(tmpdir(), "ktrader-progress-"))
  try {
    const head = await git(path, ["rev-parse", "HEAD"])
    const place = (name) =>
      git(path, ["rev-parse", "--path-format=absolute", "--git-path", name])
    const [shown, last, date, index, objects, shallow, rebase] =
      await Promise.all([
        git(path, ["branch", "--show-current"]),
        git(path, ["log", "-1", "--format=%h %s", "HEAD"]),
        git(path, ["log", "-1", "--format=%ct +0000", "HEAD"]),
        place("index"),
        place("objects"),
        place("shallow"),
        place("rebase-merge/head-name"),
      ])
    // In the middle of a rebase git shows no branch.
    const branch =
      shown ||
      (existsSync(rebase) &&
        readFileSync(rebase, "utf8").trim().replace("refs/heads/", "")) ||
      null
    // What GitHub has. A cloud clone is cut off after some commits, and those at the cut
    // came from GitHub too, also when no branch leads to them any more.
    const known = [
      "--not",
      "--remotes",
      ...(existsSync(shallow) ? lines(readFileSync(shallow, "utf8")) : []),
    ]
    const unpushed = await git(path, ["rev-list", "--count", "HEAD", ...known])
    writeFileSync(join(temp, "never"), NEVER)
    mkdirSync(join(temp, "objects"))
    const env = {
      GIT_INDEX_FILE: join(temp, "index"),
      // New objects go to the temporary folder, so the clone does not grow.
      GIT_OBJECT_DIRECTORY: join(temp, "objects"),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
      // The same files make the same commit, so a save without news costs nothing.
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    }
    if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE)

    const changed = [
      ...new Set(
        parts(
          await git(path, [
            "ls-files",
            ...["-z", "-m", "-d", "-o", "--exclude-standard"],
            `--exclude-from=${join(temp, "never")}`,
          ])
        )
      ),
    ]
    const leftOut = []
    const take = changed.filter((file) => {
      const at = lstatSync(join(path, file), { throwIfNoEntry: false })
      if (at?.isDirectory()) return false // a clone inside this folder
      if (!at || at.size <= FILE_LIMIT) return true
      leftOut.push(`${file} (too large)`)
      return false
    })
    if (take.length)
      await git(path, ["update-index", "--add", "--remove", "-z", "--stdin"], {
        env,
        input: take.join("\0") + "\0",
      })
    const tree = await treeOn(path, env, "HEAD", leftOut)
    const clean = await git(path, ["rev-parse", "HEAD^{tree}"])
    const files = lines(
      await git(path, ["diff-tree", "-r", "--name-status", clean, tree], {
        env,
      })
    )
    const row = {
      path,
      name: basename(path),
      repo,
      branch,
      head,
      last,
      unpushed: Number(unpushed),
      changed: files.length,
      files: files.slice(0, 60),
      leftOut,
      bundle: null,
      needs: [],
    }
    if (files.length === 0 && row.unpushed === 0) return row
    const save = (id, parent, message) =>
      git(path, ["commit-tree", id, "-p", parent, "-m", message], { env })
    let commit = files.length
      ? await save(tree, head, `Unsaved files of ${path}`)
      : head
    let packed = await bundleOf(path, commit, known, env)
    if (
      row.unpushed > 0 &&
      (packed.bundle.length > BUNDLE_LIMIT ||
        keysIn(await added(path, head, known)).size > 0)
    ) {
      // A commit that is not pushed has a key or is too large. So the files go without
      // these commits, on top of the last commit that GitHub has.
      const range = ["HEAD", ...known]
      const oldest = lines(
        await git(path, ["rev-list", "--first-parent", ...range])
      ).at(-1)
      const base = await git(path, ["rev-parse", `${oldest}^`])
      const said = await git(path, ["log", "--format=- %s", ...range])
      commit = await save(
        await treeOn(path, env, base, leftOut),
        base,
        `Files of ${path}, without its commits, which have a key or are too large\n\n${said}`
      )
      packed = await bundleOf(path, commit, known, env)
      row.withoutCommits = true
    }
    if (packed.bundle.length > BUNDLE_LIMIT) {
      leftOut.push("everything: too large for a save. Push the branch")
      return row
    }
    return { ...row, ...packed, commit }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

/** The lines that the unpushed commits add. */
async function added(folder, head, known) {
  const text = await run(folder, "git", [
    ...["log", "-p", "-U0", "--no-color", "--format=", head],
    ...known,
  ])
  return lines(text)
    .filter((line) => line.startsWith("+"))
    .join("\n")
}
