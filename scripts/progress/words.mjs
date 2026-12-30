/**
 * What a session was asked and what it said, from the transcript that Claude Code writes
 * on this machine. Only words of people and of the agent. Results of tools stay out: they
 * are large, and they can hold keys.
 *
 * The form of the transcript is not documented. A line that this file does not know is
 * passed over, so a new version of Claude Code costs words at worst, never a save.
 */
import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs"
import { basename, dirname, join } from "node:path"

import { KEY } from "./git.mjs"

const CHUNK = 8 * 1024 * 1024
/** Messages of the harness, which stand in the transcript like words of the owner. */
const NOT_A_PERSON =
  /^\s*(?:<(?:task-notification|system-reminder|command-|local-command|agent-message|teammate-message|wake|webhook-payload|bash-)|\[SYSTEM NOTIFICATION|\[Request interrupted|Caveat:)/
const LIMIT =
  /usage limit|hit your .{0,20}limit|limit reached|out of (?:extra )?(?:usage|credits)|credit balance/i

const cut = (text, most) =>
  text.length > most
    ? `${text.slice(0, most)}\n[${text.length - most} more characters]`
    : text

export const withoutKeys = (text) => text.replace(KEY, "[a key was here]")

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
    this.asked = []
    this.said = []
    this.summary = ""
    this.folders = new Set()
    this.state = "working"
  }

  read() {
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
    if (entry?.type !== "user" && entry?.type !== "assistant") return
    if (entry.cwd) this.folders.add(entry.cwd)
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
      this.state =
        entry.message?.stop_reason === "end_turn" ? "waiting" : "working"
      if (text) this.said = [...this.said, { when, text }].slice(-12)
      return
    }
    this.state = "working"
    if (entry.isCompactSummary) {
      this.summary = text
      return
    }
    if (!text || entry.isMeta || NOT_A_PERSON.test(text)) return
    if (entry.origin && entry.origin.kind !== "human") return
    this.asked = [...this.asked, { when, text }].slice(-40)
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

/** The words of one session and of its subagents. Keep one per session: it remembers. */
export class Session {
  constructor(path) {
    this.main = new Transcript(path)
    this.agents = new Map()
  }

  /** @returns {{ state: string, activeAt: number, folders: string[], title: string, text: string }} */
  read(now) {
    this.main.read()
    const below = join(
      dirname(this.main.path),
      basename(this.main.path, ".jsonl"),
      "subagents"
    )
    let activeAt = changedAt(this.main.path)
    const agents = []
    for (const path of filesBelow(below, /agent-[^/]*\.jsonl$/)) {
      const at = changedAt(path)
      activeAt = Math.max(activeAt, at)
      if (now - at > 24 * 3600_000) continue
      if (!this.agents.has(path)) this.agents.set(path, new Transcript(path))
      agents.push({ at, path, words: this.agents.get(path).read() })
    }
    const { asked, said, summary } = this.main
    const folders = new Set(this.main.folders)
    for (const { words } of agents)
      for (const f of words.folders) folders.add(f)
    // A turn is over only when no subagent works any more.
    const busy = agents.some(
      ({ at, words }) => now - at < 5 * 60_000 && words.state === "working"
    )
    const state =
      this.main.state === "waiting" && busy ? "working" : this.main.state
    return {
      state,
      activeAt,
      folders: [...folders],
      title: withoutKeys(
        (asked.at(-1)?.text ?? "A session without a request").split("\n")[0]
      ).slice(0, 120),
      text: withoutKeys(
        [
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
        ].join("\n\n")
      ),
    }
  }
}
