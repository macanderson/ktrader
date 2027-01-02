/**
 * Whether the bot's container has room for what runs in it, and the server for the
 * container. Without room the kernel ends the process that learns in place of the web app
 * first, and then the bots go by old numbers. The sizes are in MB, measured with stand-ins
 * for Kalshi and the store ("How much memory it has" in docs/bot-on-aws.md).
 */
import { readFile } from "node:fs/promises"
import { URL } from "node:url"

import { expect, it } from "vitest"

/** A thread of `PAPER_BOTS_A_THREAD` paper bots (src/crew.ts), and how many of these threads the docs promise room for. */
const [PAPER_THREAD, PAPER_THREADS] = [100, 5]
/** Every bot with real money has a thread of its own. */
const THREAD = 40
/** `HEAP_MB` in src/self-learning-process.ts says what is in it. */
const LEARNER = 330
/** The process with the packages of contract types: `HEAP_MB` in src/package-bridge.ts, and at most about 110 for Node and its code just before it runs out. It runs only while a strategy goes by one. */
const PACKAGES = 370
/** The process that keeps what their models remember, as large. It begins when a model first wants its memory. */
const MEMORIES = 370
/** For so many bots with real money the docs promise that it is enough. */
const BOTS = 12
/** What one bot process takes for the bots that the docs promise, without the learner. */
const ONE_BOT = PAPER_THREADS * PAPER_THREAD + BOTS * THREAD
/** What a `c8g.xlarge` has for programs, and what its system and Docker take of that. */
const [SERVER, SYSTEM] = [7_700, 300]
/** An update runs the old bot and the new one side by side for a minute or two. */
const BOTS_IN_UPDATE = 2

/** @param {string} path */
const read = (path) => readFile(new URL(path, import.meta.url), "utf8")
/** Every `--memory` in a text, in MB. @param {string} text */
const limitsIn = (text) =>
  [...text.matchAll(/--memory (\d+)([mg])\b/g)].map(
    ([, size, unit]) => Number(size) * (unit === "g" ? 1_024 : 1)
  )

it("has room for a dozen bots with real money and fifty paper bots beside the process that learns and the two of the packages", async () => {
  const [limit, ...more] = limitsIn(await read("ktrader-bot@.service"))
  expect(more).toEqual([])
  expect(limit).toBeGreaterThanOrEqual(ONE_BOT + LEARNER + PACKAGES + MEMORIES)

  // The recorder may share the server, the sign of life runs once a minute, and all of it fits.
  const [heartbeat = NaN] = limitsIn(await read("ktrader-bot.sh"))
  const aws = "../../../recorder/deploy/aws"
  const [recorder = NaN] = limitsIn(
    await read(`${aws}/ktrader-recorder.service`)
  )
  for (const stack of ["stack.yaml", `${aws}/stack.yaml`])
    expect(await read(stack)).toContain("InstanceType: c8g.xlarge")
  expect(
    SYSTEM + BOTS_IN_UPDATE * limit + recorder + heartbeat
  ).toBeLessThanOrEqual(SERVER)
})

it("moves the bot only when a second one of that size fits beside the first", async () => {
  const script = await read("ktrader-bot.sh")
  const room = Number(/^ROOM=(\d+)$/m.exec(script)?.[1])
  expect(room).toBe(ONE_BOT)
  // A full server still has that much without any swap, so it never keeps an update away for good.
  expect(room).toBeLessThanOrEqual(SERVER - SYSTEM - ONE_BOT - LEARNER)
})

it("starts in CI with as much as on the server", async () => {
  const [limit] = limitsIn(await read("ktrader-bot@.service"))
  const ci = await read("../../../../.github/workflows/ci.yml")
  const [, start = ""] =
    /refuses\(\) \{([^}]*?ktrader-bot \\\n[^}]*?src\/main\.ts)/.exec(ci) ?? []
  expect(limitsIn(start)).toEqual([limit])
})

it("ends at once after a crash: no service keeps a copy of its memory", async () => {
  // On 31 December 2026 the system's handler worked on such a copy until its limit of five
  // minutes, and for so long the bot could not start again.
  for (const service of [
    "ktrader-bot@.service",
    "../../../recorder/deploy/aws/ktrader-recorder.service",
  ])
    expect(await read(service)).toMatch(/docker run [^#]*--ulimit core=0 /)
})
