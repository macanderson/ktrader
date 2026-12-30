/**
 * What a session was asked and what it said, from the transcript that Claude Code writes
 * on this machine. Only words of people and of the agent. Results of tools stay out: they
 * are large, and they can hold keys.
 *
 * The form of the transcript is not documented. A line that this file does not know is
 * passed over, so a new version of Claude Code costs words at worst, never a save.
 */
import {
  closeSync,
  existsSync,
  openSync,
  readSync,
  readdirSync,
  statSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"

import { withoutKeys } from "./keys.mjs"

const CHUNK = 8 * 1024 * 1024
/** Messages of the harness, which stand in the transcript like words of the owner. */
const NOT_A_PERSON =
  /^\s*(?:<(?:task-notification|system-reminder|command-|local-command|agent-message|teammate-message|wake|webhook-payload|bash-)|\[SYSTEM NOTIFICATION|\[Request interrupted|Caveat:)/
/** What the owner does beside the talk with the agent. No turn begins with it. */
const BESIDE = /^\s*(?:<(?:command-|local-command|bash-)|Caveat:)/
const LIMIT =
  /usage limit|hit your .{0,20}limit|limit reached|out of (?:extra )?(?:usage|credits)|credit balance/i

/** Without keys first: half a key at the cut would no longer look like one. */
const cut = (text, most) => {
  const clean = withoutKeys(text)
  return clean.length > most
    ? `${clean.slice(0, most)}\n[${clean.length - most} more characters]`
    : clean
}

/** A value in a shell command, with or without quotes. */
const VALUE = String.raw`("[^"\n]+"|'[^'\n]+'|[^\s;&|<>()"'\x60]+)`
const NAMED = new RegExp(String.raw`(?:^|[\s;&|(])([A-Za-z_]\w*)=${VALUE}`, "g")
/** `cd x` and `git -C x`: where a command works. */
const WORKS_IN = new RegExp(
  String.raw`(?:\b(cd|pushd)\s+(?:--\s+)?|\s-C\s+)${VALUE}`,
  "g"
)
const ABSOLUTE = /(?:^|[\s"'=:(<>])(\/[^\s"';|&<>()\x60$*?]+)/g

/**
 * The paths of a shell command: `works` are those that it works in, and `names` all absolute
 * ones. It may only read those, so they count when something changed there.
 */
function pathsOf(command, cwd) {
  const values = new Map([["HOME", homedir()]])
  const bare = (text) => text.replace(/^["']|["']$/g, "")
  const filled = (text) =>
    text
      .replace(
        /\$(?:\{(\w+)\}|(\w+))/g,
        (all, a, b) => values.get(a ?? b) ?? all
      )
      .replace(/(^|[\s"'=:(<>])~(?=\/)/g, `$1${homedir()}`)
  for (const [, name, value] of command.matchAll(NAMED))
    values.set(name, filled(bare(value)))
  const text = filled(command)
  const works = []
  let at = cwd
  for (const [, moves, value] of text.matchAll(WORKS_IN)) {
    const path = resolve(at, bare(value))
    // The `cd` before it can have been in a subshell.
    works.push(path, resolve(cwd, bare(value)))
    if (moves) at = path
  }
  return { works, names: [...text.matchAll(ABSOLUTE)].map(([, path]) => path) }
}

/** The paths of a use of a tool, as `pathsOf` gives them. A file that it only reads is none. */
function placesOf({ name, input }, cwd) {
  if (typeof input?.command === "string") return pathsOf(input.command, cwd)
  const path = /^Read/.test(name)
    ? null
    : (input?.file_path ?? input?.notebook_path)
  return {
    works: typeof path === "string" ? [resolve(cwd, path)] : [],
    names: [],
  }
}

/** `/name words` from the line that Claude Code writes for a command of the owner. */
const commandOf = (text) => {
  const part = (name) =>
    new RegExp(`<command-${name}>([\\s\\S]*?)</command-${name}>`).exec(
      text
    )?.[1]
  const words = part("args")?.trim()
  return words ? `${part("name")?.trim() ?? ""} ${words}`.trim() : null
}

const textOf = (content) =>
  typeof content === "string"
    ? content
    : (Array.isArray(content) ? content : [])
        .filter((part) => part?.type === "text")
        .map((part) => part.text)
        .join("\n")

/** Reads one transcript, and later only what was added to it. */
export class Transcript {
  constructor(path) {
    this.path = path
    this.at = 0
    this.rest = Buffer.alloc(0)
    /** The first message says what the session is for, so it stays. */
    this.first = null
    this.asked = []
    this.said = []
    this.summary = ""
    /** When the owner wrote last. */
    this.askedAt = null
    this.folders = new Set()
    /** Paths that a command named. It may only have read them. */
    this.mentioned = new Set()
    this.startedAt = Infinity
    this.state = "working"
  }

  read() {
    // A new session has a hook before it has a transcript.
    if (!existsSync(this.path)) return this
    const file = openSync(this.path, "r")
    try {
      const chunk = Buffer.alloc(CHUNK)
      for (;;) {
        const size = readSync(file, chunk, 0, CHUNK, this.at)
        if (size === 0) break
        this.at += size
        const all = Buffer.concat([this.rest, chunk.subarray(0, size)])
        const end = all.lastIndexOf(10)
        this.rest = Buffer.from(all.subarray(end + 1))
        for (const line of all.toString("utf8", 0, end + 1).split("\n"))
          if (line) this.take(line)
      }
    } finally {
      closeSync(file)
    }
    return this
  }

  take(line) {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      return
    }
    // What the owner writes while a turn runs is not a line of its own kind.
    if (entry?.attachment?.type === "queued_command") {
      const { prompt, origin, isMeta } = entry.attachment
      entry = { ...entry, type: "user", message: { content: prompt } }
      Object.assign(entry, { origin, isMeta })
    }
    if (entry?.type !== "user" && entry?.type !== "assistant") return
    if (entry.cwd) this.folders.add(entry.cwd)
    this.startedAt = Math.min(
      this.startedAt,
      Date.parse(entry.timestamp) || Infinity
    )
    const text = textOf(entry.message?.content).trim()
    const when = String(entry.timestamp ?? "").slice(0, 16)
    if (entry.type === "assistant") {
      if (entry.isApiErrorMessage) {
        this.state =
          /^(?:rate_limit|billing_error)$/.test(entry.error) || LIMIT.test(text)
            ? "limit"
            : "error"
        return
      }
      const content = entry.message?.content
      for (const part of Array.isArray(content) ? content : [])
        if (part?.type === "tool_use") {
          const { works, names } = placesOf(part, entry.cwd ?? "/")
          for (const path of works) this.folders.add(path)
          for (const path of names) this.mentioned.add(path)
        }
      this.state =
        entry.message?.stop_reason === "end_turn" ? "waiting" : "working"
      if (text) this.said = [...this.said, { when, text }].slice(-12)
      return
    }
    if (!BESIDE.test(text)) this.state = "working"
    if (entry.isCompactSummary) {
      this.summary = text
      return
    }
    const words = commandOf(text) ?? (NOT_A_PERSON.test(text) ? "" : text)
    if (!words || entry.isMeta) return
    if (entry.origin && entry.origin.kind !== "human") return
    this.askedAt = entry.timestamp ?? this.askedAt
    this.first ??= { when, text: words }
    this.asked = [...this.asked, { when, text: words }].slice(-40)
  }
}

function filesBelow(folder, name) {
  try {
    return readdirSync(folder, { recursive: true })
      .filter((path) => name.test(path))
      .map((path) => join(folder, path))
  } catch {
    return []
  }
}

const changedAt = (path) => {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

const agentsOf = (path) =>
  filesBelow(
    join(dirname(path), basename(path, ".jsonl"), "subagents"),
    /agent-[^/]*\.jsonl$/
  )

/** When a session or one of its subagents wrote something last. */
export const activeAt = (path) =>
  Math.max(changedAt(path), ...agentsOf(path).map(changedAt))

/** The words of one session and of its subagents. Keep one per session: it remembers. */
export class Session {
  constructor(path) {
    this.main = new Transcript(path)
    this.agents = new Map()
  }

  /**
   * `folders` are those that the session worked in, and `mentioned` those that its commands
   * name. Its subagents count for both for as long as the session lives.
   * @returns {{ state: string, activeAt: number, startedAt: number, askedAt: string | null, folders: string[], mentioned: string[], title: string, text: string }}
   */
  read(now) {
    this.main.read()
    let activeAt = changedAt(this.main.path) || now
    const agents = []
    const folders = new Set(this.main.folders)
    const mentioned = new Set(this.main.mentioned)
    for (const path of agentsOf(this.main.path)) {
      const at = changedAt(path)
      activeAt = Math.max(activeAt, at)
      if (!this.agents.has(path)) this.agents.set(path, new Transcript(path))
      const words = this.agents.get(path).read()
      for (const folder of words.folders) folders.add(folder)
      for (const folder of words.mentioned) mentioned.add(folder)
      if (now - at < 24 * 3600_000) agents.push({ at, path, words })
    }
    const { first, said, summary } = this.main
    const asked =
      !first ||
      this.main.asked.some(
        ({ when, text }) => when === first.when && text === first.text
      )
        ? this.main.asked
        : [first, ...this.main.asked]
    // A turn is over only when no subagent works any more.
    const busy = agents.some(
      ({ at, words }) => now - at < 5 * 60_000 && words.state === "working"
    )
    const state =
      this.main.state === "waiting" && busy ? "working" : this.main.state
    return {
      state,
      activeAt,
      startedAt: this.main.startedAt,
      askedAt: this.main.askedAt,
      folders: [...folders],
      mentioned: [...mentioned],
      title: withoutKeys(asked.at(-1)?.text ?? "A session without a request")
        .split("\n")[0]
        .slice(0, 120),
      text: [
        "## What the owner asked, oldest first",
        ...asked.map(({ when, text }) => `**${when}**\n\n${cut(text, 4000)}`),
        "## The last words of the session",
        ...said.map(({ when, text }) => `**${when}**\n\n${cut(text, 4000)}`),
        ...(agents.length ? ["## Its subagents of the last 24 hours"] : []),
        ...agents
          .sort((a, b) => b.at - a.at)
          .slice(0, 40)
          .map(({ at, path, words }) =>
            [
              `### ${basename(path, ".jsonl")}: ${words.state}, last active ${new Date(at).toISOString().slice(0, 16)}`,
              `Task: ${cut(words.asked[0]?.text ?? "not known", 4000)}`,
              `Last words: ${cut(words.said.at(-1)?.text ?? "none", 2000)}`,
            ].join("\n\n")
          ),
        ...(summary
          ? [
              "## The session's own summary of all that came before its last compaction",
              cut(summary, 60_000),
            ]
          : []),
      ].join("\n\n"),
    }
  }
}
