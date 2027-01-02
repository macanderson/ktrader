/**
 * The two pipes between the bot and a process that runs a package of contract types: one
 * message a line, as JSON `[wire, news]`. The bot writes to the input of that process and
 * reads what it says from its fourth file (`PIPE`), so that a package which writes to its
 * outputs cannot break a line. The bot's end is `package-bridge.ts`.
 */
import { Socket } from "node:net"
import type { Readable } from "node:stream"

import type { PackageWire } from "./package-odds"

/** The file of the process that it writes its messages to. */
export const PIPE = 3
/** The longest message that the bot takes: a memory with three days of readings is about a million characters for each underlying. The first thread of the bot reads it, and stands still for about 15 ms a million. It ends a process that sends a longer one. */
export const SAID_MOST = 16_000_000

/**
 * Hands on each whole line of `stream`. A line longer than `max` characters is never held
 * as a whole: `over` is called, and nothing is read from then on.
 */
export function linesOf(
  stream: Readable,
  max: number,
  line: (text: string) => void,
  over: () => void = () => undefined
): void {
  let parts: string[] = []
  let length = 0
  let isOver = false
  stream.setEncoding("utf8").on("data", (data: string) => {
    for (let from = 0; !isOver;) {
      const end = data.indexOf("\n", from)
      const part = data.slice(from, end < 0 ? data.length : end)
      length += part.length
      if (length > max) {
        isOver = true
        parts = []
        over()
        return
      }
      parts.push(part)
      if (end < 0) return
      const whole = parts.join("")
      parts = []
      length = 0
      from = end + 1
      line(whole)
    }
  })
}

type Hear = (news: unknown) => void
const heard = new Map<string, Hear>()
let output: Socket | null = null

/** Writes a message to the bot. Resolves once the system has taken it, so it is on its way whatever this process does next. */
export const tellBot = (wire: string, news: unknown): Promise<void> =>
  write(JSON.stringify([wire, news]))

function write(line: string): Promise<void> {
  output ??= new Socket({ fd: PIPE, readable: false, writable: true }).on(
    "error",
    () => process.exit(0)
  )
  return new Promise((done) => output?.write(`${line}\n`, () => done()))
}

/** What is in the bot's messages, and the end of the bot: its process is gone when the input closes. */
function listen(): void {
  linesOf(process.stdin, Infinity, (line) => {
    const [wire, news] = JSON.parse(line) as [string, unknown]
    heard.get(wire)?.(news)
  })
  process.stdin.on("close", () => process.exit(0))
}

/**
 * In a process of a package: the way to the bot, which passes on what is on the wire of that
 * name. `post` throws for a message over `SAID_MOST`, and its callers say so as the problem of
 * that model or memory. The rest of the process goes on.
 */
export function botWire<News>(name: string): PackageWire<News> {
  return {
    post(news) {
      const line = JSON.stringify([name, news])
      if (line.length > SAID_MOST)
        throw new Error(
          `A message of ${line.length} characters was not sent: the most is ${SAID_MOST}.`
        )
      void write(line)
    },
    onNews: (listener) => {
      if (heard.size === 0) listen()
      heard.set(name, listener as Hear)
    },
  }
}
