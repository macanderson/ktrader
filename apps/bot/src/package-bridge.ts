/**
 * Runs a package's code in a process of its own, as the learner does
 * (`self-learning-process.ts`), and puts that process on the wires of the bot's threads.
 * A package that runs out of memory, hangs or crashes takes that process along and nothing
 * else. `package-process.ts` decides when one is started, and ends one that gives no answer.
 *
 * - It comes after the bots for the processor and first when memory runs out.
 * - Of the bot's settings it gets those that its caller names, and no key for Kalshi. That
 *   is why this is `spawn`: `fork` would hand on `--env-file`, and with it every key. This
 *   is no wall: code that the same user runs can read the bot's memory and files.
 * - It ends with the bot: when its input closes, and when the bot ends in good order.
 * - The bot holds little for it. While more than `WAITING_MOST` waits to be read, what
 *   comes is dropped: a question is asked again, and so is a memory that a model has none of.
 *   Any other memory or state is lost then, and the next one takes its place.
 *   What it says is bounded by `SAID_MOST` and checked before any thread hears it.
 */
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { once } from "node:events"
import type { Readable } from "node:stream"
import { BroadcastChannel } from "node:worker_threads"

import {
  isId,
  isNumber,
  isOdds,
  listOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"

import type { Env } from "./config"
import type { BringsMemory, SaysState, WantsMemory } from "./package-memory"
import { MEMORY_WIRE, PACKAGE_WIRE } from "./package-odds"
import type { PackageAnswer } from "./package-odds"
import { linesOf, PIPE, SAID_MOST } from "./package-pipe"
import type { IndexEvent } from "./package-readings"
import { lastInLine, tsxLoader } from "./self-learning-process"
import { PAPER_NICE } from "./thread-priority"

/** What the process says around each `make` of a memory, so that the bot can end one that never comes back. */
export const MAKING_WIRE = "making"
/**
 * What the heap of such a process may take. The one that keeps the memories may take as
 * much: it goes through weeks of minutes. What lies outside the heap, such as typed arrays,
 * is not counted: then the container's limit ends this process first.
 * `apps/bot/deploy/aws/memory.test.mjs` checks that the container has room for both.
 */
export const HEAP_MB = 256
/**
 * A `make` that takes longer is ended, and the next one begins again from nothing. So this has
 * to be enough for the longest past that a first start reads from Kalshi at `BULK_PACE`. A
 * package of five series read 25,200 tokens from a memory two weeks old, and about 1,200 more
 * for each further day (`package-bridge.test.ts`): 21 minutes. Contract types `make` at the same time out of
 * one budget, so it is enough for two such types and not for three: with a third, make them one after the other.
 */
export const MAKE_MS = 60 * 60_000
/** What may wait to be read by the process before more is dropped. One message beyond it can be large. */
export const WAITING_MOST = 8_000_000
/** Of what it writes to its error output, the end is kept: how it crashed. */
const LAST_WORDS = 10_000
/** And so much of that is said in the log. */
const SAID_OF_WORDS = 300
/** So long its last words are waited for. Something that it started can hold the output open. */
const WORDS_MS = 1_000

/** Which of the two a process is, as far as the wires go. */
export type PackageRole = "odds" | "memory"

/** What goes to it, by wire and kind. */
const TO: Record<PackageRole, Record<string, readonly string[]>> = {
  odds: { [PACKAGE_WIRE]: ["ask", "heard"], [MEMORY_WIRE]: ["memory"] },
  memory: { [MEMORY_WIRE]: ["wants", "state"] },
}

const isString: Check<string> = (value) => typeof value === "string"
const isAny = (value: unknown): value is unknown => value !== undefined
const is =
  <T extends string>(word: T): Check<T> =>
  (value): value is T =>
    value === word
const about = { contractTypeId: isId, modelVersion: isString }

const isProblem = shape<{ problem: string }>({ problem: isString })
const isOddsSaid = shape<{
  modelVersion: string
  model: number | null
  blended: number | null
  why?: string
}>({
  modelVersion: isString,
  model: orNull(isOdds),
  blended: orNull(isOdds),
  why: orMissing(isString),
})
const isAnswer = shape<PackageAnswer>({
  kind: is("answer"),
  to: isString,
  now: isNumber,
  minuteTs: orNull(isNumber),
  ticker: isString,
  says: (value): value is PackageAnswer["says"] =>
    isProblem(value) || isOddsSaid(value),
})
const isWants = shape<WantsMemory>({ kind: is("wants"), ...about })
const isState = shape<SaysState>({
  kind: is("state"),
  ...about,
  saidTs: isNumber,
  memory: isAny,
})
const isReading = shape<IndexEvent>({
  type: is("index"),
  coin: orMissing(isString),
  tick: shape<IndexEvent["tick"]>({
    ts: isNumber,
    provenTs: orMissing(isNumber),
    value: isNumber,
    source: (value): value is "official" | "estimate" =>
      value === "official" || value === "estimate",
    venues: orMissing(isNumber),
  }),
})
const isMemory = shape<BringsMemory>({
  kind: is("memory"),
  ...about,
  memory: isAny,
  readings: listOf(isReading),
  stateTs: orMissing(isNumber),
})

/** What is taken from it, by wire. */
const FROM: Record<PackageRole, Record<string, ((v: unknown) => boolean)[]>> = {
  odds: {
    [PACKAGE_WIRE]: [isAnswer, isWants],
    [MEMORY_WIRE]: [isWants, isState],
  },
  memory: {
    [MEMORY_WIRE]: [isMemory],
    [MAKING_WIRE]: [
      shape<{ contractTypeId: string; isDone: boolean }>({
        contractTypeId: isId,
        isDone: (value): value is boolean => typeof value === "boolean",
      }),
    ],
  },
}

/** A message of that process, or null for what is none. */
function saidIn(
  role: PackageRole,
  line: string
): { wire: string; news: object } | null {
  try {
    const [wire, news] = JSON.parse(line) as [string, object]
    const checks = Object.hasOwn(FROM[role], wire) ? FROM[role][wire] : []
    return checks?.some((check) => check(news)) ? { wire, news } : null
  } catch {
    return null
  }
}

export interface PackageProcess {
  /** Resolves with how it ended, in words. Never rejects. */
  ended: Promise<string>
  end(): void
}

export interface BridgeOptions {
  heapMb?: number
  makeMs?: number
  /** Runs `run` after `ms`, unless what it gives is called first. */
  after?: (ms: number, run: () => void) => () => void
  /** Hears how much waits to be read, after each message that went to the process or was dropped. */
  waiting?: (bytes: number, isDropped: boolean) => void
}

const afterTimeout = (ms: number, run: () => void): (() => void) => {
  const timer = setTimeout(run, ms)
  timer.unref()
  return () => {
    clearTimeout(timer)
  }
}

/** The last line of an error that says which one, or else the last line. */
const errorIn = (words: string): string => {
  const lines = words.trim().split("\n")
  const line =
    lines.findLast((one) => /^\s*\w*Error\b/.test(one)) ?? lines.at(-1) ?? ""
  return line.trim().slice(0, SAID_OF_WORDS)
}

/**
 * Starts the process and puts it on the wires.
 *
 * @param env Exactly what it gets. @param first Messages for it before any other.
 */
export function startPackageProcess(
  role: PackageRole,
  main: string,
  env: Env,
  first: readonly (readonly [string, object])[] = [],
  {
    heapMb = HEAP_MB,
    makeMs = MAKE_MS,
    after = afterTimeout,
    waiting,
  }: BridgeOptions = {}
): PackageProcess {
  let child: ChildProcess
  try {
    child = spawn(
      "/bin/sh",
      [
        ...["-c", lastInLine(PAPER_NICE), process.execPath],
        `--max-old-space-size=${heapMb}`,
        ...(main.endsWith(".ts") ? ["--import", tsxLoader()] : []),
        main,
      ],
      { env, stdio: ["pipe", "inherit", "pipe", "pipe"] }
    )
  } catch (error) {
    // Most of what can go wrong comes as an event. Too little memory for another process is thrown, and would end the bot.
    return {
      ended: Promise.resolve(`It did not run: ${String(error)}`),
      end: () => undefined,
    }
  }
  const input = child.stdin
  const errors = child.stderr
  // There are no pipes when the bot cannot open another file.
  const pipes = child.stdio as ChildProcess["stdio"] | undefined
  const said = pipes?.[PIPE] as Readable | null | undefined
  // An error that nobody hears ends the process that it happens in, and that is the bot.
  for (const one of [child, input, errors, said])
    one?.on("error", () => undefined)
  /** Why the bot has ended it. */
  let why: string | null = null
  const kill = (reason: string): void => {
    why ??= reason
    child.kill("SIGKILL")
  }
  const leave = (): void => kill("The bot ended.")
  process.on("exit", leave)

  let words = ""
  errors?.setEncoding("utf8").on("data", (part: string) => {
    words = (words + part).slice(-LAST_WORDS)
  })

  const send = (wire: string, news: object): void => {
    if (!input?.writable) return
    const isDropped = input.writableLength > WAITING_MOST
    if (!isDropped) input.write(`${JSON.stringify([wire, news])}\n`)
    waiting?.(input.writableLength, isDropped)
  }
  for (const [wire, news] of first) send(wire, news)

  // One channel for each wire that it is on. Like a thread, it does not hear its own.
  const names = new Set([...Object.keys(TO[role]), ...Object.keys(FROM[role])])
  names.delete(MAKING_WIRE)
  const channels = new Map(
    [...names].map((name) => {
      const channel = new BroadcastChannel(name)
      channel.unref()
      channel.onmessage = (event) => {
        const { data } = event as { data: { kind: string } }
        if (TO[role][name]?.includes(data.kind)) send(name, data)
      }
      return [name, channel] as const
    })
  )

  /** The `make`s that run, each with what calls off its end. */
  const makes = new Map<string, () => void>()
  const making = (news: { contractTypeId: string; isDone: boolean }): void => {
    const { contractTypeId: id, isDone } = news
    makes.get(id)?.()
    makes.delete(id)
    if (isDone) return
    const reason = `The \`make\` of the memory of ${id} took longer than ${makeMs / 60_000} minutes.`
    makes.set(
      id,
      after(makeMs, () => {
        kill(reason)
      })
    )
  }
  if (said)
    linesOf(
      said,
      SAID_MOST,
      (line) => {
        const message = saidIn(role, line)
        if (!message) kill("It said something that is no message of a package.")
        else if (message.wire === MAKING_WIRE)
          making(message.news as Parameters<typeof making>[0])
        else channels.get(message.wire)?.postMessage(message.news)
      },
      () => {
        kill(`It said more than ${SAID_MOST} characters in one message.`)
      }
    )

  // It never ends by itself. Left alone it would keep a process going that wants to end.
  child.unref()
  for (const one of [input, errors, said])
    (one as { unref?: () => void } | null | undefined)?.unref?.()

  const hasEnded = async (): Promise<string> => {
    try {
      const heard = errors && once(errors, "close").catch(() => undefined)
      const [code, signal] = (await once(child, "exit")) as [
        number | null,
        string | null,
      ]
      let stopWaiting = (): void => undefined
      await Promise.race([
        heard,
        new Promise<void>((done) => (stopWaiting = after(WORDS_MS, done))),
      ])
      stopWaiting()
      if (why !== null) return why
      if (words.includes("heap out of memory"))
        return `It ran out of memory: its heap may take ${heapMb} MB.`
      // The kernel says nothing. But nobody else kills a process in the container.
      if (signal === "SIGKILL")
        return "It was killed, as the system does when memory runs out."
      return `It ended with ${signal ?? `exit code ${code}`}. ${errorIn(words)}`.trim()
    } catch (error) {
      return `It did not run: ${String(error)}`
    } finally {
      process.off("exit", leave)
      for (const off of makes.values()) off()
      for (const channel of channels.values()) channel.close()
      errors?.destroy()
      said?.destroy()
    }
  }
  return {
    ended: hasEnded(),
    end: () => {
      kill("It was ended.")
    },
  }
}
