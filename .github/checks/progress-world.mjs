/**
 * A made-up GitHub, home and work folder for the tests of scripts/progress.mjs. Import this
 * before anything of scripts/progress: it sets where these look.
 */
import { execFileSync, spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before } from "node:test"
import { fileURLToPath } from "node:url"

const PROGRAM = fileURLToPath(
  new URL("../../scripts/progress.mjs", import.meta.url)
)
export const top = mkdtempSync(join(tmpdir(), "progress-"))
export const hub = join(top, "macanderson")
export const home = join(top, "home")
export const SESSION = "11111111-2222-4333-8444-555555555555"
export const settings = {
  ...process.env,
  CI: "",
  HOME: home,
  TMPDIR: join(top, "tmp"),
  CLAUDE_CONFIG_DIR: join(home, ".claude"),
  CLAUDE_CODE_SESSION_ID: SESSION,
  CLAUDE_CODE_REMOTE: "",
  CLAUDE_CODE_REMOTE_SESSION_ID: "",
  KTRADER_PROGRESS_HOME: join(home, "state"),
  KTRADER_PROGRESS_REMOTE: join(hub, "ktrader-data.git"),
  KTRADER_CLONES: hub,
  KTRADER_WORK: join(top, "lanes"),
  GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
}
// What a test calls without the program uses these too. Without them it would write into the
// real state of the machine that it runs on.
for (const name of [
  "KTRADER_PROGRESS_HOME",
  "KTRADER_PROGRESS_REMOTE",
  "KTRADER_CLONES",
  "KTRADER_WORK",
])
  process.env[name] = settings[name]

/** Not a key: it only has the form of one. In two parts, so that no scan finds it here. */
export const KEY = `ghp_${"a1B2".repeat(9)}`
export const OTHER_KEY = KEY.replace("a", "z")

export const git = (cwd, ...args) => {
  // Without a folder, git would work in the repository that this test is in.
  if (!cwd?.startsWith(top))
    throw new Error(`Not a folder of the tests: ${cwd}`)
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: settings,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}
export const write = (folder, files) => {
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(folder, name), text)
}
export const commit = (folder, message) => {
  git(folder, "add", "-A")
  git(folder, "commit", "-q", "-m", message)
  return git(folder, "rev-parse", "HEAD")
}
let count = 0
/** A new clone of the made-up macanderson/ktrader. */
export const clone = (...options) => cloneOf("ktrader", ...options)
export function cloneOf(repo, ...options) {
  const folder = join(top, `clone-${count++}`)
  git(top, "clone", "-q", ...options, `file://${hub}/${repo}.git`, folder)
  return folder
}
export const program = (args, { input = "", env = {}, cwd = top } = {}) =>
  spawnSync(process.execPath, [PROGRAM, ...args], {
    ...{ encoding: "utf8", env: { ...settings, ...env }, cwd, input },
  })

const line = (entry) => `${JSON.stringify(entry)}\n`
/** Lines of a transcript of Claude Code. */
export const ask = (text, more = {}) =>
  line({
    type: "user",
    timestamp: "2026-12-30T06:00:00Z",
    message: { content: text },
    ...more,
  })
/** What somebody sent while a turn was running. */
export const queued = (text, kind) =>
  line({
    type: "attachment",
    attachment: {
      type: "queued_command",
      prompt: [{ type: "text", text }],
      origin: { kind },
    },
  })
export const say = (text, stop = "end_turn", more = {}) =>
  line({
    type: "assistant",
    message: { content: [{ type: "text", text }], stop_reason: stop },
    ...more,
  })
export const use = (name, input, more = {}) =>
  line({
    type: "assistant",
    message: {
      content: [{ type: "tool_use", name, input }],
      stop_reason: "tool_use",
    },
    ...more,
  })

before(() => {
  mkdirSync(settings.KTRADER_PROGRESS_HOME, { recursive: true })
  mkdirSync(settings.TMPDIR)
  writeFileSync(
    settings.GIT_CONFIG_GLOBAL,
    '[user]\nname = agent\nemail = agent@example.com\n[init]\ndefaultBranch = main\n[protocol "file"]\nallow = always\n'
  )
  for (const repo of ["ktrader", "ktrader-data"]) {
    const bare = join(hub, `${repo}.git`)
    mkdirSync(bare, { recursive: true })
    git(bare, "init", "-q", "--bare")
    git(bare, "config", "uploadpack.allowAnySHA1InWant", "true")
    const first = join(top, `first-${repo}`)
    git(top, "clone", "-q", bare, first)
    mkdirSync(join(first, "notes"))
    mkdirSync(join(first, "data"))
    write(first, {
      "a.txt": "one\n",
      "gone.txt": "here\n",
      "made-up.txt": `${KEY}\n`,
      "data/large.txt": "large\n",
      "notes/a.md": "# a\nStatus: working - a\nBranch: x\n",
      ".gitignore": "ignored/\n",
    })
    commit(first, "first")
    write(first, { "a.txt": "one\ntwo\n" })
    commit(first, "second")
    git(first, "push", "-q", "origin", "main", "main:handoff")
  }
})
/** Whether a process runs. One that ended, and that nobody asked for its result, does not. */
export const lives = (pid) =>
  /^[^Z\s]/.test(
    spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
    }).stdout.trim()
  )
/**
 * Ends the saver, which goes when its file is gone, and waits for that. It must not outlive a
 * test, because it writes into folders that the test deletes.
 */
export async function endSaver(state = settings.KTRADER_PROGRESS_HOME) {
  const file = join(state, "saver.json")
  if (!existsSync(file)) return
  const { pid } = JSON.parse(readFileSync(file, "utf8"))
  rmSync(file)
  for (let n = 0; lives(pid); n++) {
    if (n > 300) throw new Error(`The saver ${pid} of a test does not end`)
    await new Promise((done) => setTimeout(done, 100))
  }
}
after(async () => {
  await endSaver()
  rmSync(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})
