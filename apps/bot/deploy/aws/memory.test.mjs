/**
 * Whether the bot's container has room for what runs in it, and the server for the
 * container. Without room the kernel ends the process that learns in place of the web app
 * first, and then the bots go by old numbers. The sizes are in MB, measured with stand-ins
 * for Kalshi and the store ("How much memory it has" in docs/bot-on-aws.md).
 */
import { readFile } from "node:fs/promises"
import { URL } from "node:url"

import { expect, it } from "vitest"

/** The first thread with all paper bots. */
const FIRST_THREAD = 100
/** Every bot with real money has a thread of its own. */
const THREAD = 40
/** `HEAP_MB` in src/self-learning-process.ts says what is in it. */
const LEARNER = 330
/** For so many bots with real money the docs promise that it is enough. */
const BOTS = 12
/** What a `t4g.small` has for programs, and what its system and Docker take of that. */
const [SERVER, SYSTEM] = [1_850, 300]

/** @param {string} path */
const read = (path) => readFile(new URL(path, import.meta.url), "utf8")
/** Every `--memory` in a text, in MB. @param {string} text */
const limitsIn = (text) =>
  [...text.matchAll(/--memory (\d+)([mg])\b/g)].map(
    ([, size, unit]) => Number(size) * (unit === "g" ? 1_024 : 1)
  )

it("has room for a dozen bots with real money beside the process that learns", async () => {
  const [limit, ...more] = limitsIn(await read("ktrader-bot@.service"))
  expect(more).toEqual([])
  expect(limit).toBeGreaterThanOrEqual(FIRST_THREAD + BOTS * THREAD + LEARNER)

  // Once a minute the sign of life runs beside it, and all of it fits into the server.
  const [heartbeat = NaN] = limitsIn(await read("ktrader-bot.sh"))
  expect(await read("stack.yaml")).toContain("InstanceType: t4g.small")
  expect(SYSTEM + limit + heartbeat).toBeLessThanOrEqual(SERVER)
})

it("starts in CI with as much as on the server", async () => {
  const [limit] = limitsIn(await read("ktrader-bot@.service"))
  const ci = await read("../../../../.github/checks/bot-image.sh")
  const [, start = ""] =
    /refuses\(\) \{([^}]*?ktrader-bot \\\n[^}]*?src\/main\.ts)/.exec(ci) ?? []
  expect(limitsIn(start)).toEqual([limit])
})
