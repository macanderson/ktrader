/**
 * The Backtest page on sample data, for its browser test.
 *
 * The page gets its data from file storage, and a test has none. So the test
 * runs its own stand-in for Vercel's Blob service, fills it with made-up
 * contracts, and starts a second copy of the built app that is told to use it
 * (`backtest-blob.mjs`). Everything between the browser and the storage is the
 * real thing: the page, the worker, the routes, the lock. The made-up contracts
 * exist only inside the test.
 */
import type { ChildProcess } from "node:child_process"
import { execFile, spawn } from "node:child_process"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import type { MarketBars } from "@ktrader/core"
import { withWindowStrikes } from "@ktrader/core/sim/ladder-hour"
import { bitcoinDays } from "@ktrader/core/testing/bitcoin-days"
import { blobStore } from "@ktrader/db"
import type { BlobService } from "@ktrader/db/testing/blob-service"
import { createBlobService, TEST_TOKEN } from "@ktrader/db/testing/blob-service"

import {
  publishSample,
  SAMPLE_DATASET,
  sampleDays,
} from "../lib/backtest/testing"
import { NO_LOCK } from "./servers"
import { test as base } from "./support"

const DAY = 86_400_000
/** Monday, 7 September 2026, in UTC. */
export const FIRST_DAY = Date.UTC(2026, 8, 7)
/** Five weeks are open, and the four days after them are locked. */
export const OPEN_DAYS = 35
export const LOCKED_DAYS = 4
export const PER_DAY = 12
export const LOCKED_FROM = FIRST_DAY + OPEN_DAYS * DAY

/** The sample's second day, 8 September, lacks this many events. */
export const MISSING_EVENTS = 3

/** The made-up contracts, one list for each day. */
export const sampleMarkets = (): MarketBars[][] =>
  sampleDays({
    firstDay: FIRST_DAY,
    days: OPEN_DAYS + LOCKED_DAYS,
    perDay: PER_DAY,
    withOdds: true,
    withNightlyOdds: true,
  })

export const HOURLY_SAMPLE = "sample-hourly"
/** The price levels of every hour of the same days, as the history job saves them: each knows the strike of the window that closes with its hour. */
export const sampleLevels = (): MarketBars[][] =>
  bitcoinDays({
    ...{ seed: 11, days: OPEN_DAYS + LOCKED_DAYS, firstDay: FIRST_DAY },
  }).map(({ windows, hourly }) => withWindowStrikes(hourly, windows))

const APP = fileURLToPath(new URL("..", import.meta.url))
const PRELOAD = new URL("backtest-blob.mjs", import.meta.url).href
const NEXT = createRequire(import.meta.url).resolve("next/dist/bin/next")

const isBlobService = (host: string): boolean =>
  host === "vercel.com" || host.endsWith(".blob.vercel-storage.com")

/** A port that is free right now. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

interface Served {
  origin: string
  close(): Promise<void>
}

/** The stand-in over HTTP, for the app's server. `service` is asked each time, so a test can put in a fresh one. */
async function serveBlobs(service: () => BlobService): Promise<Served> {
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const parts: Buffer[] = []
      for await (const part of incoming) parts.push(part as Buffer)
      const headers = new Headers()
      for (const [name, value] of Object.entries(incoming.headers))
        if (typeof value === "string" && name !== "host")
          headers.set(name, value)
      // "/vercel.com/api/blob?x" stands for "https://vercel.com/api/blob?x".
      const answer = await service().fetch(
        new Request(`https:/${incoming.url ?? "/"}`, {
          method: incoming.method,
          headers,
          body: parts.length > 0 ? Buffer.concat(parts) : undefined,
        })
      )
      outgoing.writeHead(answer.status, Object.fromEntries(answer.headers))
      outgoing.end(Buffer.from(await answer.arrayBuffer()))
    })().catch((error: unknown) => {
      outgoing.writeHead(502)
      outgoing.end(String(error))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

/** The built app in `folder` on a port of its own, with these settings and no others for its storage. */
async function serveApp(
  folder: string,
  settings: Record<string, string>
): Promise<Served> {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const said: string[] = []
  const app: ChildProcess = spawn(
    process.execPath,
    [NEXT, "start", "-p", String(port), "-H", "127.0.0.1"],
    {
      cwd: folder,
      // Empty, not missing: a setting that is missing would be read from a local .env file.
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        DATABASE_URL: "",
        BLOB_STORE_ID: "",
        BLOB_READ_WRITE_TOKEN: "",
        // Like the tests' main server, this one has no lock: see `servers.ts`.
        ...NO_LOCK,
        ...settings,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  )
  app.stdout?.on("data", (text: Buffer) => said.push(text.toString()))
  app.stderr?.on("data", (text: Buffer) => said.push(text.toString()))
  const close = (): Promise<void> =>
    new Promise((resolve) => {
      if (app.exitCode !== null || app.signalCode !== null) return resolve()
      app.once("exit", () => resolve())
      app.kill()
    })

  for (let waited = 0; waited < 60_000; waited += 250) {
    if (app.exitCode !== null) break
    const answer = await fetch(`${origin}/api/backtest`).catch(() => null)
    if (answer?.ok) return { origin, close }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  await close()
  throw new Error(`The app did not start:\n${said.join("")}`)
}

/** Runs `work` with this process's requests to the Blob service going to the stand-in. */
async function withBlobs<T>(
  service: BlobService,
  work: () => Promise<T>
): Promise<T> {
  const send = globalThis.fetch
  const token = process.env.BLOB_READ_WRITE_TOKEN
  process.env.BLOB_READ_WRITE_TOKEN = TEST_TOKEN
  globalThis.fetch = (input, init) => {
    const request = new Request(input, init)
    return isBlobService(new URL(request.url).host)
      ? service.fetch(request)
      : send(input, init)
  }
  try {
    return await work()
  } finally {
    globalThis.fetch = send
    if (token === undefined) delete process.env.BLOB_READ_WRITE_TOKEN
    else process.env.BLOB_READ_WRITE_TOKEN = token
  }
}

interface SampleApp extends Served {
  /** Empties the storage and puts the sample dataset in, and with `hours` the one of hourly levels too. */
  fill(hours?: "hours"): Promise<void>
}

/** The app on a stand-in of its own, with these settings on top. */
async function serveSample(
  folder: string,
  settings: Record<string, string>
): Promise<SampleApp> {
  let service = createBlobService()
  const blobs = await serveBlobs(() => service)
  const app = await serveApp(folder, {
    BLOB_READ_WRITE_TOKEN: TEST_TOKEN,
    BLOB_TEST_SERVICE: blobs.origin,
    NODE_OPTIONS: `--import=${PRELOAD}`,
    ...settings,
  }).catch(async (error: unknown) => {
    await blobs.close()
    throw error
  })
  return {
    origin: app.origin,
    async fill(hours) {
      service = createBlobService()
      await withBlobs(service, async () => {
        await publishSample(
          blobStore(),
          sampleMarkets(),
          LOCKED_FROM,
          SAMPLE_DATASET,
          { 1: MISSING_EVENTS }
        )
        if (hours)
          await publishSample(
            blobStore(),
            sampleLevels(),
            LOCKED_FROM,
            HOURLY_SAMPLE
          )
      })
    },
    async close() {
      await app.close()
      await blobs.close()
    },
  }
}

/**
 * A Postgres database to commit rules in, for the one test that takes a rule
 * to the locked weeks. Give it a database that may be thrown away: the test
 * writes a rule and its runs into it. Without one, that test is skipped.
 * The database may be empty: the deploy step runs on it first.
 *
 *   E2E_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres
 */
export const DATABASE = process.env.E2E_DATABASE_URL ?? ""

const DB_PACKAGE = fileURLToPath(
  new URL("../../../packages/db", import.meta.url)
)

/** The deploy step, as `pnpm --filter @ktrader/db migrate --new-database` runs it. */
async function migrate(url: string): Promise<void> {
  await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "scripts/migrate.ts", "--new-database"],
    { cwd: DB_PACKAGE, env: { ...process.env, DATABASE_OWNER_URL: url } }
  )
}

export const test = base.extend<
  {
    /** Sends the test's pages to the app with the sample data, freshly filled. No database. */
    sample: Served
    /** The same with a second dataset, of hourly levels. */
    sampleWithHours: Served
    /** The same with the database of `E2E_DATABASE_URL`. */
    sampleWithDatabase: Served
    /** Sends the test's pages to an app without file storage and without a database. */
    bare: Served
  },
  {
    /** Where the built app is. */
    appFolder: string
    sampleApp: SampleApp
    databaseApp: SampleApp
    bareApp: Served
  }
>({
  appFolder: [APP, { scope: "worker" }],
  sampleApp: [
    async ({ appFolder }, provide) => {
      const app = await serveSample(appFolder, {})
      await provide(app)
      await app.close()
    },
    { scope: "worker", timeout: 120_000 },
  ],
  databaseApp: [
    async ({ appFolder }, provide) => {
      // A skipped test sets this up too.
      if (DATABASE) await migrate(DATABASE)
      const app = await serveSample(appFolder, { DATABASE_URL: DATABASE })
      await provide(app)
      await app.close()
    },
    { scope: "worker", timeout: 120_000 },
  ],
  bareApp: [
    async ({ appFolder }, provide) => {
      const app = await serveApp(appFolder, {})
      await provide(app)
      await app.close()
    },
    { scope: "worker", timeout: 120_000 },
  ],
  sample: async ({ sampleApp }, provide) => {
    await sampleApp.fill()
    await provide(sampleApp)
  },
  sampleWithHours: async ({ sampleApp }, provide) => {
    await sampleApp.fill("hours")
    await provide(sampleApp)
  },
  sampleWithDatabase: async ({ databaseApp }, provide) => {
    await databaseApp.fill()
    await provide(databaseApp)
  },
  bare: async ({ bareApp }, provide) => provide(bareApp),
})
