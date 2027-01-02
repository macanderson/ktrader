/** One turn: one `stella run`, from its start to its last line. `stream-json` is Stella's own form: one event a line. */
import { spawn } from "node:child_process"

import type { CodingEntry } from "@ktrader/agent/sessions"

import { openCosts, type UsageEvent } from "./cost"

export interface TurnAsked {
  /** `stella`, behind the words that make it another user. */
  command: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
  model: string
  /** Stella's settings for the effort. */
  overlay: string | null
  /** The conversation that goes on. Null for a new one. */
  resume: string | null
  /** Null lets a turn that was cut off go on where it stopped. */
  prompt: string | null
  /** About how many letters the model has to read before the prompt: the conversation that goes on. 0 for a new one. */
  heardLetters: number
  /** The most that one answer of this session counted so far: what one counts of which nothing is known. */
  dearestUsd: number
  /** How long it may run. One that hangs would keep its place and its checkout for ever. */
  limitMs: number
}

export interface TurnHeard {
  /** Once, when the model has answered for the first time: it has read the prompt. */
  onRead(stella: string): void
  onEntry(entry: CodingEntry): void
  /** A message that was sent into the running turn has reached the model. */
  onSteered(text: string): void
  /** For every answer. `isReported` is false when nobody said the cost, and it is assumed (`cost.ts`). */
  onCost(usd: number, isReported: boolean): void
}

export interface TurnEnd {
  ok: boolean
  problem: string | null
  /** Stella took no prompt: the turn before was cut off, and has to go on without one first. */
  isPartway?: boolean
}

export interface Turn {
  /** Stella's name for the conversation, as soon as it is known. */
  stella(): string | null
  stop(): void
  ended: Promise<TurnEnd>
}

/** How long Stella may take to put itself and its commands to an end. */
const STOP_MS = 10_000
const MINUTE_MS = 60_000
/** The most that is shown of the input of a tool. */
const MOST_OF_INPUT = 300
/** Stella's words for a turn that had ended just before the machine stopped. */
const NOTHING_LEFT = "nothing to continue"
/** And for a prompt while a turn waits to go on. */
const PARTWAY = "stopped partway through a turn"

export type RunTurn = (asked: TurnAsked, heard: TurnHeard) => Turn

export const runTurn: RunTurn = (asked, heard) => {
  const [file = "stella", ...before] = asked.command
  const child = spawn(
    file,
    [
      ...before,
      "run",
      "--output-format",
      "stream-json",
      "--model",
      asked.model,
      ...(asked.overlay ? ["--config-overlay", asked.overlay] : []),
      ...(asked.resume ? ["--resume", asked.resume] : []),
      ...(asked.prompt === null ? [] : ["-"]),
    ],
    { cwd: asked.cwd, env: asked.env, stdio: ["pipe", "pipe", "pipe"] }
  )
  // It may end before it has read everything.
  child.stdin.on("error", () => undefined)
  child.stdin.end(asked.prompt ?? "")

  let stella = asked.resume
  let isRead = false
  let end: TurnEnd | null = null
  let complaint = ""
  const costOf = openCosts(asked)
  const hear = (line: string): void => {
    const event = eventIn(line)
    if (event === null) return
    if (event.status === "error")
      end = event.reason?.includes(NOTHING_LEFT)
        ? { ok: true, problem: null }
        : {
            ok: false,
            problem: event.reason ?? null,
            ...(event.reason?.includes(PARTWAY) && { isPartway: true }),
          }
    if (event.type === "run_complete") end ??= { ok: true, problem: null }
    const cost = costOf(event)
    if (cost) heard.onCost(cost.usd, cost.isReported)
    if (event.type === "step_usage" && !isRead && stella !== null) {
      isRead = true
      heard.onRead(stella)
    }
    if (event.type === "steered" && event.cause === "user")
      heard.onSteered(event.text ?? "")
    const entry = entryOf(event)
    if (entry) heard.onEntry(entry)
  }
  eachLine(child.stdout, hear)
  eachLine(child.stderr, (line) => {
    const named = /^stella: session (ses-[\w-]+)$/.exec(line)?.[1]
    if (named) stella = named
    else if (line.trim() !== "") complaint = line.trim()
  })

  let killer: NodeJS.Timeout | null = null
  const stop = (): void => {
    child.kill("SIGTERM")
    killer ??= setTimeout(() => {
      child.kill("SIGKILL")
      // `close` waits for them, and a program that Stella started can hold them open.
      child.stdout.destroy()
      child.stderr.destroy()
    }, STOP_MS)
  }
  /** Set at the limit, unless Stella had said by then how the turn ended. Goes before what it says of the stop. */
  let timedOut: TurnEnd | null = null
  const limit = setTimeout(() => {
    if (end === null)
      timedOut = {
        ok: false,
        problem: `The turn timed out: it ran for ${asked.limitMs / MINUTE_MS} minutes, which is its limit.`,
      }
    stop()
  }, asked.limitMs)
  return {
    stella: () => stella,
    stop,
    ended: new Promise((resolve) => {
      child.once("error", (error) => {
        clearTimeout(limit)
        resolve({
          ok: false,
          problem: `Stella did not start: ${error.message}`,
        })
      })
      child.once("close", () => {
        clearTimeout(limit)
        if (killer) clearTimeout(killer)
        resolve(
          timedOut ??
            end ?? {
              ok: false,
              problem: complaint || "Stella ended without a word.",
            }
        )
      })
    }),
  }
}

interface Event extends UsageEvent {
  status?: string
  reason?: string
  text?: string
  message?: string
  cause?: string
  call?: { name: string; input: Record<string, unknown> }
  phase?: { phase: string; instruction_preview?: string }
  sub_agent_id?: string
}

function eventIn(line: string): Event | null {
  try {
    return JSON.parse(line) as Event
  } catch {
    return null
  }
}

/** What of an event a reader wants to see. The work of a subagent is shown as one line. */
function entryOf(event: Event): CodingEntry | null {
  if (event.sub_agent_id) return null
  const { type, text = "", message = "", call, phase } = event
  if (type === "text" && text.trim() !== "")
    return { kind: "said", text: text.trim() }
  if (type === "error") return { kind: "problem", text: message }
  if (type === "sub_agent" && phase?.phase === "started")
    return {
      kind: "did",
      text: `subagent: ${phase.instruction_preview ?? ""}`,
    }
  if (type === "tool_start" && call && call.name !== "delegate")
    return { kind: "did", text: `${call.name}: ${inputWords(call.input)}` }
  return null
}

function inputWords(input: Record<string, unknown>): string {
  const { command, path } = input
  const words =
    typeof command === "string"
      ? command
      : typeof path === "string"
        ? path
        : JSON.stringify(input)
  return words.slice(0, MOST_OF_INPUT)
}

function eachLine(
  from: NodeJS.ReadableStream,
  hear: (line: string) => void
): void {
  let rest = ""
  from.setEncoding("utf8")
  from.on("data", (part: string) => {
    const lines = (rest + part).split("\n")
    rest = lines.pop() ?? ""
    lines.forEach(hear)
  })
  from.on("end", () => {
    if (rest !== "") hear(rest)
  })
}
