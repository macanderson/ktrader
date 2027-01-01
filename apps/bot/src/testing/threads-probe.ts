/**
 * A process with real threads, for `workers.test.ts`, which starts it and reads what it
 * prints. It trades nothing: each thread only does what the threads of the bot do with
 * each other.
 */
import "../crash"

import { OLD_BOTS } from "@ktrader/core/bots/list"

import { crewOn, placeOf } from "../threads"
import type { ThreadTask } from "../threads"
import { channelWire, linesWritten, taskOfThread, workersOf } from "../workers"

const say = (line: string): boolean => process.stdout.write(`${line}\n`)
const wire = channelWire("probe")
const task = taskOfThread()

/** More than a thread's output holds at once, so that an end which does not wait would lose some. */
const LINES = 2_000

if (task) {
  if (task.thread === "crashes") throw new Error("This thread is broken")
  const { crew, runs } = placeOf(task, wire)
  const left = new Promise<void>((done) => {
    // A thread lives as long as something of its own does. The channel keeps none alive.
    const timer = setInterval(() => {
      if (crew.list === null) return
      crew.say(task.thread, { isOn: false, series: ["KXBTC15M"], account: 0 })
      if (!crew.isToldToLeave) return
      clearInterval(timer)
      done()
    }, 5)
  })
  await left
  say(
    `thread runs ${crew.bots
      .filter(runs)
      .map(({ id }) => id)
      .join()}`
  )
  for (let i = 1; i <= LINES; i++) say(`line ${i}`)
  say("thread is done")
  await linesWritten()
  process.exit(0)
}

const start = workersOf(import.meta.url)
const taskFor = (thread: string): ThreadTask => ({
  thread,
  holder: "h",
  startedTs: 1,
  attempt: 1,
})
say(`crashed with ${await start(taskFor("crashes"))}`)
const crew = crewOn(wire)
crew.read({ bots: OLD_BOTS, changed: {} })
const ended = start(taskFor("real"))
while (crew.claims()[0]?.isOn !== false)
  await new Promise((done) => setTimeout(done, 5))
say(`heard ${JSON.stringify(crew.claims())}`)
crew.leave()
say(`ended with ${await ended}`)
await linesWritten()
process.exit(0)
