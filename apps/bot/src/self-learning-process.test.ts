/** The process itself. Everything here waits for what the process does, never for time to pass. */
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import type { Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { DAYS_BEHIND_A_NIGHT } from "@ktrader/core/pricing/nightly"
import type { DocumentStore } from "@ktrader/db"
import { folderStore } from "@ktrader/db"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { saveIndexDay } from "@ktrader/live/index-days"
import type { SelfLearningOrder } from "@ktrader/live/jobs/self-learning"
import { readNights } from "@ktrader/live/nights"
import { indexDayOf, leaveNights } from "@ktrader/live/testing/nights"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  createSelfLearning,
  FIRST_WAIT_MS,
  GRACE_MS,
  KILL_MS,
  TURN_MS,
} from "./self-learning"
import { selfLearningStarter } from "./self-learning-process"
import { EVENTS } from "./testing/self-learning-stand-in"
import type { About } from "./testing/self-learning-stand-in"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const MIDNIGHT = Date.UTC(2026, 11, 29)
const NOW = MIDNIGHT + 5 * 60 * MINUTE

const fileOf = (name: string): string =>
  fileURLToPath(new URL(`testing/${name}.ts`, import.meta.url))
const STAND_IN = fileOf("self-learning-stand-in")

const orderFor = (role: string, nights: string[] = []): SelfLearningOrder => ({
  now: NOW,
  until: NOW + TURN_MS,
  usual: [role],
  nightly: [],
  nights,
})

/** A bot's settings, with every key that it may have. None of these values may turn up in the process. */
const SECRETS = {
  KALSHI_API_KEY_ID: "secret-read-id",
  KALSHI_PRIVATE_KEY: "secret-read-key",
  KALSHI_TRADE_API_KEY_ID: "secret-trade-id",
  KALSHI_TRADE_PRIVATE_KEY: "secret-trade-key",
  KALSHI_DEMO_API_KEY_ID: "secret-demo-id",
  KALSHI_DEMO_PRIVATE_KEY: "secret-demo-key",
  DATABASE_URL: "postgres://secret-login",
  NODE_OPTIONS: "--title=secret-option",
  SOMETHING_NEW: "secret-of-tomorrow",
}

let folder: string
let server: Server
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "self-learning-"))
  // The process takes the folder for the repository, and keeps its documents in there.
  await writeFile(join(folder, "pnpm-workspace.yaml"), "")
  server = createServer().listen(join(folder, EVENTS))
  await once(server, "listening")
})
afterEach(async () => {
  server.close()
  await rm(folder, { recursive: true, force: true })
})

/** A shell adds these by itself. */
const SHELLS_OWN = ["PWD", "OLDPWD", "SHLVL", "_"]
const envWith = (more: Record<string, string> = {}) => ({
  PATH: "/usr/bin:/bin",
  TMPDIR: folder,
  ...more,
})
const start = (order: SelfLearningOrder, main = STAND_IN) =>
  selfLearningStarter(envWith(SECRETS), main)(order)

/** What the stand-in sends. `gone` resolves when its process is. */
async function events() {
  const [socket] = (await once(server, "connection")) as [
    NodeJS.ReadableStream & { setEncoding(name: string): void },
  ]
  socket.setEncoding("utf8")
  const gone = once(socket, "close")
  let heard = ""
  const waiting = new Set<() => void>()
  socket.on("data", (part: string) => {
    heard += part
    for (const look of waiting) look()
  })
  return {
    gone,
    hears: (what: string): Promise<void> =>
      new Promise((done) => {
        const look = (): void => {
          if (!heard.includes(what)) return
          waiting.delete(look)
          done()
        }
        waiting.add(look)
        look()
      }),
  }
}

const storeIn = (): DocumentStore =>
  folderStore(join(folder, "data", "documents"))

describe("the process that learns in place of the web app", () => {
  it("gets the token of the file store and no other secret", async () => {
    const env = envWith({
      ...SECRETS,
      NODE_ENV: "production",
      BLOB_READ_WRITE_TOKEN: "token-of-the-store",
    })
    const { ended } = selfLearningStarter(env, STAND_IN)(orderFor("tells"))
    const { report, detail } = await ended
    expect(report).toMatchObject({
      state: "up_to_date",
      problem: null,
      moved: { usual: {}, nightly: {}, nights: {} },
    })
    const { about } = JSON.parse(detail.split("\n").at(-1) ?? "") as {
      about: About
    }
    const given = Object.entries(about.env).filter(
      ([name]) => !SHELLS_OWN.includes(name)
    )
    expect(Object.fromEntries(given)).toEqual({
      PATH: "/usr/bin:/bin",
      TMPDIR: folder,
      NODE_ENV: "production",
      BLOB_READ_WRITE_TOKEN: "token-of-the-store",
    })
    expect(JSON.stringify(about)).not.toContain("secret")
    // The bot was started with a file of keys. The process must not read it either.
    expect(about.flags.join(" ")).toMatch(
      /^--max-old-space-size=\d+ --import file:\S+$/
    )
  })

  it("gets the bucket and its region once the documents are there", async () => {
    const bucket = { DOCUMENTS_BUCKET: "my-bucket", AWS_REGION: "us-east-2" }
    const env = envWith({ ...SECRETS, ...bucket })
    const { ended } = selfLearningStarter(env, STAND_IN)(orderFor("tells"))
    const { detail } = await ended
    const { about } = JSON.parse(detail.split("\n").at(-1) ?? "") as {
      about: About
    }
    expect(about.env).toMatchObject(bucket)
  })

  it.runIf(process.platform === "linux")(
    "comes last for the processor and first when memory runs out, with every thread",
    async () => {
      const { detail } = await start(orderFor("tells")).ended
      const { about } = JSON.parse(detail.split("\n").at(-1) ?? "") as {
        about: About
      }
      expect(about.niceness?.length).toBeGreaterThan(4)
      expect(new Set(about.niceness)).toEqual(new Set([19]))
      expect(about.oomScore).toBe(1_000)
    }
  )

  it("learns into the bot's file store with the real functions, and ends by itself", async () => {
    const store = storeIn()
    for (let day = 1; day <= DAYS_BEHIND_A_NIGHT; day++)
      await saveIndexDay(store, "BTC", indexDayOf(MIDNIGHT - day * DAY))
    await leaveNights(store, "BTC", [MIDNIGHT - DAY])
    const { report, detail } = await start(orderFor("learns", ["BTC"])).ended
    expect(detail).toContain('"used":{"seconds":')
    expect(report).toMatchObject({
      state: "up_to_date",
      problem: null,
      moved: { usual: {}, nightly: {}, nights: { BTC: MIDNIGHT } },
    })
    expect((await readNights(store, "BTC"))?.through).toBe(MIDNIGHT)
  })

  it.each([
    ["crashes", "The stand-in crashed."],
    ["fills", "heap out of memory"],
    ["babbles", "It ended with exit code 0."],
  ])("may crash: one that %s", async (role, why) => {
    const { report, detail } = await start(orderFor(role)).ended
    expect(report).toBeNull()
    expect(detail).toContain(why)
  })

  it("says when it was memory that ran out, and not when the bot has killed it", async () => {
    const heap = await start(orderFor("fills")).ended
    expect(heap.isOutOfMemory).toBe(true)
    const crash = await start(orderFor("crashes")).ended
    expect(crash.isOutOfMemory).toBe(false)

    // The kernel ends the process like this when the container has no memory left.
    expect(await start(orderFor("dies")).ended).toEqual({
      report: null,
      detail: "It ended with SIGKILL. ",
      isOutOfMemory: true,
    })

    const again = events()
    const hanging = start(orderFor("hangs"))
    const { hears } = await again
    await hears("ready")
    hanging.kill()
    expect(await hanging.ended).toMatchObject({
      report: null,
      isOutOfMemory: false,
    })
  })

  it("may not even start", async () => {
    const { report, detail } = await start(orderFor(""), fileOf("nowhere"))
      .ended
    expect(report).toBeNull()
    expect(detail).toMatch(/^It ended with exit code 1\..*nowhere/s)
  })

  it("may find no free file to start with, and the bot goes on", async () => {
    // A bot that has so many files open that the system gives it no more.
    const few = 'ulimit -n 100; exec "$0" "$@"'
    const bot = spawn(
      "/bin/sh",
      [
        ...["-c", few, process.execPath, "--import", "tsx"],
        ...[fileOf("self-learning-parent"), JSON.stringify(orderFor("tells"))],
        "no free file",
      ],
      { env: envWith(), stdio: ["ignore", "pipe", "inherit"] }
    )
    let said = ""
    bot.stdout.setEncoding("utf8").on("data", (part: string) => (said += part))
    expect(await once(bot, "close")).toEqual([0, null])
    expect(JSON.parse(said)).toEqual({
      report: null,
      detail: "It did not run: Error: spawn /bin/sh EMFILE",
    })
  })

  it("is killed when it is over its time and does not hear", async () => {
    const step = new StepClock(NOW)
    const lines: { message: string; detail?: string }[] = []
    const heard = events()
    let ended: Promise<unknown> = Promise.resolve()
    const learning = createSelfLearning({
      clock: { now: step.now, after: step.timers.after },
      log: (_, message, { detail }) => lines.push({ message, detail }),
      start(order) {
        const process = start({ ...order, usual: ["hangs"] })
        ended = process.ended
        return process
      },
    })
    const look = (): void =>
      learning.look(
        step.now(),
        { usual: { KXBTC15M: MIDNIGHT - DAY }, nightly: {}, nights: {} },
        { usual: {}, nightly: {}, nights: {} }
      )
    look()
    step.runUntil(NOW + FIRST_WAIT_MS + MINUTE)
    look()
    const { hears, gone } = await heard
    await hears("ready")
    step.runUntil(step.now() + TURN_MS + GRACE_MS)
    await hears("told to end")
    step.runUntil(step.now() + KILL_MS)
    await gone
    await ended
    expect(lines).toEqual([
      {
        message: expect.stringContaining(
          "Its process did not end in time."
        ) as string,
        detail: "It ended with SIGKILL. ",
      },
    ])
  })

  it("ends in good order when it is told to, and gives the lease back", async () => {
    const heard = events()
    const process = start(orderFor("waits", ["BTC"]))
    const { hears } = await heard
    await hears("asked")
    const lease = async (): Promise<unknown> =>
      JSON.parse(
        new TextDecoder().decode(
          (await storeIn().read("jobs/leases/kalshi.json"))?.body
        )
      )
    expect(await lease()).toMatchObject({ until: NOW + TURN_MS + 15_000 })
    process.end()
    expect((await process.ended).report).toMatchObject({ state: "behind" })
    expect(await lease()).toMatchObject({ until: 0 })
  })

  it("ends with the bot, also with one that is killed", async () => {
    const heard = events()
    const bot = spawn(
      process.execPath,
      [
        ...["--import", "tsx", fileOf("self-learning-parent")],
        JSON.stringify(orderFor("waits", ["BTC"])),
      ],
      { env: envWith(), stdio: "ignore" }
    )
    const { hears, gone } = await heard
    await hears("asked")
    bot.kill("SIGKILL")
    // Kalshi never answers, and the turn has minutes to go. Only the end of the bot ends it.
    await gone
  })
})
