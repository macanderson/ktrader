/** The process of a package itself. Everything here waits for what happens, never for time to pass. */
import { spawn } from "node:child_process"
import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { BroadcastChannel, Worker } from "node:worker_threads"

import { BULK_PACE } from "@ktrader/live/jobs/kalshi"
import { describe, expect, it } from "vitest"

import type { Log } from "./log"
import { MAKE_MS, startPackageProcess, WAITING_MOST } from "./package-bridge"
import type { BridgeOptions, PackageProcess } from "./package-bridge"
import type { WantsMemory } from "./package-memory"
import { MEMORY_WIRE, PACKAGE_WIRE } from "./package-odds"
import type { PackageNews } from "./package-odds"
import { SAID_MOST } from "./package-pipe"
import {
  HANGS_MS,
  keepMemoryProcess,
  keepPackageProcess,
  memoryStarter,
  packageStarter,
  packageWire,
  START_AGAIN_MS,
} from "./package-process"
import { market } from "./testing/bench"

const STAND_IN = fileURLToPath(
  new URL("testing/package-stand-in.ts", import.meta.url)
)
const PATH = "/usr/bin:/bin"
const start = (role: string, options?: BridgeOptions): PackageProcess =>
  startPackageProcess(
    "odds",
    STAND_IN,
    { PATH, CONTRACT_PACKAGES: role },
    [],
    options
  )

const question: PackageNews = {
  ...{ kind: "ask", from: "test", now: 0, minuteTs: null },
  ...{ spec: market(), quote: null, index: [] },
}
/** A thread that trades: asks, and gives the next message of the kind that it hears. */
function trader(name = PACKAGE_WIRE) {
  const channel = new BroadcastChannel(name)
  return {
    channel,
    hears: <News>(kind: string): Promise<News> =>
      new Promise((done) => {
        channel.onmessage = (event) => {
          const { data } = event as { data: { kind: string } }
          if (data.kind === kind) done(data as News)
        }
      }),
  }
}
type Answer = { says: { problem: string } }

const SECRETS = {
  KALSHI_TRADE_API_KEY_ID: "secret-trade-id",
  KALSHI_TRADE_PRIVATE_KEY: "secret-trade-key",
  DATABASE_URL: "postgres://secret-login",
  NODE_OPTIONS: "--title=secret-option",
  SOMETHING_NEW: "secret-of-tomorrow",
}
/** A shell adds these by itself. */
const SHELLS_OWN = ["PWD", "OLDPWD", "SHLVL", "_"]
const ownOf = (env: object): string[] =>
  Object.keys(env)
    .filter((name) => !SHELLS_OWN.includes(name))
    .sort()

describe("MAKE_MS", () => {
  it("is twice what a first start from a memory two weeks old reads from Kalshi", () => {
    // Counted for a package of five series with a contract every 15 minutes, 14 days behind.
    const tokens = 25_200
    expect((MAKE_MS / 1_000) * BULK_PACE.perSecond).toBeGreaterThan(2 * tokens)
  })
})

describe("the process of a package", () => {
  const settings = {
    ...SECRETS,
    ...{ PATH, CONTRACT_PACKAGES: "@example/sample" },
    ...{ BLOB_READ_WRITE_TOKEN: "token-of-the-store", AWS_REGION: "us-east-2" },
  }

  it("gets the names of the packages and no key", async () => {
    const one = trader()
    const answered = one.hears<Answer>("answer")
    const process = packageStarter(settings, STAND_IN)()
    one.channel.postMessage(question)
    const env = JSON.parse((await answered).says.problem) as object
    expect(ownOf(env)).toEqual(["CONTRACT_PACKAGES", "PATH"])
    process.end()
    expect(await process.ended).toBe("It was ended.")
    one.channel.close()
  })

  it("keeps memories with the settings of the store and no other key", async () => {
    const one = trader(MEMORY_WIRE)
    const brought = one.hears<{ memory: object }>("memory")
    const process = memoryStarter(
      settings,
      STAND_IN
    )([{ kind: "wants", contractTypeId: "a", modelVersion: "1" }])
    expect(ownOf((await brought).memory)).toEqual([
      "AWS_REGION",
      "BLOB_READ_WRITE_TOKEN",
      "CONTRACT_PACKAGES",
      "PATH",
    ])
    process.end()
    await process.ended
    one.channel.close()
  })

  it.each(["lists", "maps"])(
    "may run out of memory with %s, and every thread here goes on",
    async (role) => {
      const other = new Worker(
        `const { parentPort } = require("node:worker_threads")
         parentPort.on("message", (said) => parentPort.postMessage(said))`,
        { eval: true }
      )
      const process = start(role, { heapMb: 64 })
      const one = trader()
      one.channel.postMessage(question)
      expect(await process.ended).toBe(
        "It ran out of memory: its heap may take 64 MB."
      )
      other.postMessage("still there?")
      expect(await once(other, "message")).toEqual(["still there?"])
      await other.terminate()
      one.channel.close()
    }
  )

  it("is ended when it hangs, and started again", async () => {
    const lines: string[] = []
    const log: Log = (_level, message) => lines.push(message)
    let now = 0
    const started: PackageProcess[] = []
    const wire = packageWire(PACKAGE_WIRE)
    keepPackageProcess(
      wire,
      () => {
        const process = start("hangs")
        started.push(process)
        return process
      },
      () => now,
      log
    )
    const one = trader()
    const answered = trader().hears<Answer>("answer")
    // The first question starts it, and what is on the wire from then on it hears.
    const asked = one.hears<PackageNews>("ask")
    const first = new BroadcastChannel(PACKAGE_WIRE)
    first.postMessage(question)
    await asked
    first.postMessage(question)
    expect((await answered).says.problem).toBe("I hang now.")
    for (const at of [1, HANGS_MS + 1]) {
      now = at
      const heard = one.hears("ask")
      first.postMessage(question)
      await heard
    }
    await started[0]?.ended
    expect(lines.join(" ")).toContain("gave no answer for 60 seconds")
    now = START_AGAIN_MS + HANGS_MS
    const again = one.hears("ask")
    first.postMessage(question)
    await again
    // The keeper hears a question at the latest in the same turn as the test.
    await new Promise((done) => setImmediate(done))
    expect(started).toHaveLength(2)
    started[1]?.end()
    await started[1]?.ended
    first.close()
    one.channel.close()
  })

  it.each([
    ["exits", "It ended with exit code 3."],
    ["garbles", "It said something that is no message of a package."],
    ["floods", `It said more than ${SAID_MOST} characters in one message.`],
  ])("may go wrong: one that %s", async (role, why) => {
    const process = start(role)
    const one = trader()
    one.channel.postMessage(question)
    expect(await process.ended).toBe(why)
    one.channel.close()
  })

  it("has a make that never comes back ended, and it is tried again", async () => {
    const limits: (() => void)[] = []
    let isMaking = (): void => undefined
    const making = (): Promise<void> => new Promise((done) => (isMaking = done))
    const after: BridgeOptions["after"] = (ms, run) => {
      if (ms === 123_000) {
        limits.push(run)
        isMaking()
      }
      return () => undefined
    }
    const restarts: (() => void)[] = []
    let isGone = (): void => undefined
    const lines: string[] = []
    let hear: (news: PackageNews) => void = () => undefined
    const wants: WantsMemory = {
      ...{ kind: "wants", contractTypeId: "sample", modelVersion: "sample-1" },
    }
    const type = (await import("@ktrader/contracts/sample")).contracts
      .contractTypes[0]
    keepMemoryProcess(
      { post: () => undefined, onNews: (listener) => (hear = listener) },
      (wanted) =>
        startPackageProcess(
          "memory",
          STAND_IN,
          { PATH, CONTRACT_PACKAGES: "makes" },
          wanted.map((news) => [MEMORY_WIRE, news] as const),
          { after, makeMs: 123_000 }
        ),
      (_ms, run) => {
        restarts.push(run)
        isGone()
      },
      (_level, message) => lines.push(message)
    )
    const first = making()
    hear({ ...wants, contractTypeId: type?.id ?? "" })
    await first
    const gone = new Promise<void>((done) => (isGone = done))
    limits[0]?.()
    await gone
    expect(lines.join(" ")).toContain("took longer than 2.05 minutes")
    const second = making()
    restarts[0]?.()
    await second
    const goneAgain = new Promise<void>((done) => (isGone = done))
    limits[1]?.()
    await goneAgain
    // The same reason is not said twice.
    expect(lines.filter((line) => line.includes("took longer"))).toHaveLength(1)
  })

  it("may not even start, and the bot goes on", async () => {
    // Like too little memory for another process, this is thrown and comes as no event.
    const PATH = "x".repeat(200_000)
    const process = startPackageProcess("odds", STAND_IN, { PATH })
    process.end()
    expect(await process.ended).toMatch(/^It did not run: .*E2BIG/)
  })

  it("says how large a message is that it cannot send, and goes on", async () => {
    const process = start("large")
    const one = trader()
    for (let times = 0; times < 2; times++) {
      const answer = one.hears<Answer>("answer")
      one.channel.postMessage(question)
      expect((await answer).says.problem).toMatch(
        /^A message of 40000\d{3} characters was not sent: the most is 16000000\.$/
      )
    }
    process.end()
    await process.ended
    one.channel.close()
  })

  it("ends with a bot that is killed", async () => {
    const parent = fileURLToPath(
      new URL("testing/package-parent.ts", import.meta.url)
    )
    const bot = spawn(process.execPath, ["--import", "tsx", parent], {
      env: { PATH, CONTRACT_PACKAGES: "waits" },
      stdio: ["ignore", "pipe", "inherit"],
    })
    await once(bot.stdout, "data")
    bot.kill("SIGKILL")
    await once(bot, "exit")
    // The process of the package has the same output, so this closes when that one is gone too.
    bot.stdout.resume()
    await once(bot.stdout, "close")
  })

  it("holds little for a process that reads nothing", async () => {
    const heard: { bytes: number; isDropped: boolean }[] = []
    let isAll = (): void => undefined
    const all = new Promise<void>((done) => (isAll = done))
    const process = start("deaf", {
      waiting(bytes, isDropped) {
        heard.push({ bytes, isDropped })
        if (heard.length === 40) isAll()
      },
    })
    const one = trader()
    const large = { ...market(), ticker: "x".repeat(1_000_000) }
    for (let sent = 0; sent < 40; sent++)
      one.channel.postMessage({ ...question, spec: large })
    await all
    expect(heard.some(({ isDropped }) => isDropped)).toBe(true)
    expect(Math.max(...heard.map(({ bytes }) => bytes))).toBeLessThan(
      WAITING_MOST + 1_100_000
    )
    process.end()
    await process.ended
    one.channel.close()
  })
})
