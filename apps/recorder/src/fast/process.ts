/**
 * Starts the process of the fast feeds and looks after it, from the process that records Kalshi.
 * All that crosses over is a short status every five seconds. Whatever happens over there, a crash,
 * a hang or a flood, nothing here waits for it or throws.
 */
import { fork } from "node:child_process"
import { fileURLToPath } from "node:url"

import type { Clock } from "@ktrader/live/clock"

import { MINUTE, SECOND } from "../format"
import type { FastReport, FastStatus } from "../health"
import { reasonOf, sentence } from "../log"
import type { Log } from "../log"

/** The part of a child process that is used here. */
export interface Child {
  on(event: "message", listener: (message: unknown) => void): unknown
  on(event: "exit", listener: (code: number | null) => void): unknown
  on(event: "error", listener: (error: Error) => void): unknown
  kill(signal: "SIGTERM" | "SIGKILL"): unknown
}

const FIRST_WAIT = 5 * SECOND
const LONGEST_WAIT = 5 * MINUTE
/** A process that ran this long earns a quick start again. */
const LASTED = 10 * MINUTE
/** It speaks every five seconds. After this long without a word it hangs, and is ended. */
const SILENT = MINUTE
/** A source without news for this long is worth a word, as on Kraken and Bitstamp. */
const LATE = MINUTE
const STOP_WITHIN = 10 * SECOND

/** What the process may know: the stores and the folder, never Kalshi's key or the webhook. */
export const fastEnv = (
  env: Readonly<Record<string, string | undefined>>
): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(env).filter(
      ([name]) =>
        !name.startsWith("KALSHI_") && !name.startsWith("RECORDER_NOTIFY_")
    )
  )

export const forkFast = (
  env: Readonly<Record<string, string | undefined>>
): Child =>
  fork(fileURLToPath(new URL("./main.ts", import.meta.url)), [], {
    env: fastEnv(env),
    execArgv: ["--max-old-space-size=192", "--import", "tsx"],
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  })

const isStatus = (message: unknown): message is FastStatus =>
  typeof message === "object" &&
  message !== null &&
  "feeds" in message &&
  "copies" in message

export class FastProcess {
  private child: Child | null = null
  private status: FastStatus | null = null
  private startedTs = 0
  private heardTs = 0
  /** Since when nothing was heard of a process that works. Null while the one that runs now has spoken. */
  private downTs: number | null
  private starts = 0
  private failures = 0
  private stopping = false
  private cancelRetry: (() => void) | null = null
  private readonly cancelWatch: () => void
  private onGone: () => void = () => undefined

  constructor(
    private readonly options: { start: () => Child; clock: Clock; log: Log }
  ) {
    this.downTs = options.clock.now()
    this.cancelWatch = options.clock.every(5 * SECOND, () => {
      if (this.child && options.clock.now() - this.heardTs > SILENT) {
        options.log("warn", "The process of the fast feeds hangs. It is ended.")
        this.heardTs = options.clock.now()
        this.child.kill("SIGKILL")
      }
    })
    this.start()
  }

  /** For the recorder's health. Trouble here is a note and never makes the recorder unhealthy. */
  report(): FastReport {
    const now = this.options.clock.now()
    const { status, downTs } = this
    const running = downTs === null
    const notes: string[] = []
    // Not since the last start: one that ends soon after each start would look fine.
    if (downTs !== null && (this.child === null || now - downTs > LATE))
      notes.push("The fast feeds are not recorded: their process is down.")
    if (running && status && status.paused !== null)
      notes.push(`The fast feeds have stopped for a while: ${status.paused}.`)
    const late = Object.entries(status?.feeds ?? {})
      .filter(([, lastTs]) => now - (lastTs ?? this.startedTs) > LATE)
      .map(([key]) => key.replace(":", " "))
    if (running && status?.paused === null && late.length > 0)
      notes.push(`No prices are arriving from ${late.join(", ")}.`)
    notes.push(
      ...(status?.copies.problems ?? []).map((text) => `Fast feeds: ${text}`)
    )
    return {
      spot: status?.feeds ?? {},
      notes,
      fast: { running, starts: this.starts, status },
    }
  }

  /** Lets it end its files. Never takes longer than ten seconds. */
  async stop(): Promise<void> {
    this.stopping = true
    this.cancelWatch()
    this.cancelRetry?.()
    const { child } = this
    if (!child) return
    await new Promise<void>((resolve) => {
      const cancel = this.options.clock.after(STOP_WITHIN, () => {
        child.kill("SIGKILL")
        resolve()
      })
      this.onGone = () => {
        cancel()
        resolve()
      }
      child.kill("SIGTERM")
    })
  }

  private start(): void {
    const { clock, log } = this.options
    this.startedTs = this.heardTs = clock.now()
    this.starts += 1
    let child: Child
    try {
      child = this.options.start()
    } catch (error) {
      this.gone(null, reasonOf(error))
      return
    }
    this.child = child
    child.on("message", (message) => {
      if (this.child !== child || !isStatus(message)) return
      this.heardTs = clock.now()
      this.downTs = null
      this.status = message
    })
    child.on("error", (error) => {
      log("warn", `The process of the fast feeds: ${sentence(reasonOf(error))}`)
      // One that could not be started never exits.
      if (this.downTs !== null) this.gone(child, reasonOf(error))
    })
    child.on("exit", (code) => {
      this.gone(child, `it ended with ${code ?? "a signal"}`)
    })
  }

  private gone(child: Child | null, why: string): void {
    if (this.child !== child) return
    this.child = null
    this.downTs ??= this.options.clock.now()
    // When each source last spoke stays known. Only the process is gone.
    this.onGone()
    if (this.stopping) return
    const { clock, log } = this.options
    if (clock.now() - this.startedTs > LASTED) this.failures = 0
    const wait = Math.min(FIRST_WAIT * 2 ** this.failures, LONGEST_WAIT)
    this.failures += 1
    log(
      "warn",
      `The fast feeds are down, because ${sentence(why)} They start again in ${wait / SECOND} seconds. Kalshi is recorded as before.`
    )
    this.cancelRetry = clock.after(wait, () => {
      this.start()
    })
  }
}
