import type { DocumentStore } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import type { JobReport, JobTools } from "@ktrader/live/jobs/report"
import { readRuns } from "@ktrader/live/jobs/runs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { withoutSecrets } from "../../../server/secrets"

import { cronJob, readKey } from "./cron"

vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))

const SECRET = "a-long-secret-for-the-scheduler"
const NOW = Date.UTC(2026, 11, 28, 17, 5)

const call = (
  handler: (request: Request) => Promise<Response>,
  authorization?: string
): Promise<Response> =>
  handler(
    new Request("https://ktrader.test/api/cron/test", {
      headers: authorization === undefined ? {} : { authorization },
    })
  )

const report = (tools: JobTools): JobReport<{ words: string }> => ({
  job: "test",
  startedTs: tools.clock.now(),
  tookMs: 0,
  missing: [],
  did: { words: "fine" },
  left: null,
})

const log = vi.spyOn(console, "log")
const logError = vi.spyOn(console, "error")
/** The one line a run leaves in the log. */
const lineOf = (spy: typeof log | typeof logError): unknown => {
  expect(spy).toHaveBeenCalledTimes(1)
  return JSON.parse(String(spy.mock.calls[0]?.[0]))
}

const connect = (store: DocumentStore | undefined): void => {
  ;(globalThis as { ktraderDocuments?: DocumentStore }).ktraderDocuments = store
}

beforeEach(() => {
  log.mockReset().mockReturnValue(undefined)
  logError.mockReset().mockReturnValue(undefined)
  connect(memoryStore())
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv("CRON_SECRET", SECRET)
  vi.stubEnv("BLOB_STORE_ID", undefined)
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", undefined)
})
afterEach(() => {
  connect(undefined)
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe("cronJob", () => {
  it("runs the job for whoever sends the secret, and answers with its report", async () => {
    const run = vi.fn((tools: JobTools) => Promise.resolve(report(tools)))
    const response = await call(cronJob("news", 300, run), `Bearer ${SECRET}`)

    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("content-type")).toBe("application/json")
    expect(await response.json()).toEqual({
      job: "test",
      startedTs: NOW,
      tookMs: 0,
      missing: [],
      did: { words: "fine" },
      left: null,
    })
    // The job is told to be done when the function's time is up.
    const [tools] = run.mock.calls[0] ?? []
    expect(tools?.deadline).toBe(NOW + 300_000)
    expect(tools?.store.kind).toBe("memory")
    expect(tools?.signal).toBeInstanceOf(AbortSignal)
  })

  it("turns away everybody else, and never starts the job", async () => {
    const run = vi.fn((tools: JobTools) => Promise.resolve(report(tools)))
    const handler = cronJob("news", 60, run)
    const wrong = [
      undefined,
      "",
      SECRET,
      `Bearer ${SECRET}x`,
      `Bearer ${SECRET.slice(0, -1)}`,
      `bearer ${SECRET}`,
      "Bearer ",
      "Bearer undefined",
    ]
    for (const authorization of wrong) {
      const response = await call(handler, authorization)
      expect(response.status).toBe(401)
      expect(response.headers.get("cache-control")).toBe("no-store")
      const body = await response.text()
      expect(body).toContain("The secret is missing or wrong.")
      expect(body).not.toContain(SECRET)
    }
    expect(run).not.toHaveBeenCalled()
  })

  it("lets nobody in while CRON_SECRET is not set, and says what to do", async () => {
    const run = vi.fn((tools: JobTools) => Promise.resolve(report(tools)))
    for (const unset of [undefined, "", "   "]) {
      vi.stubEnv("CRON_SECRET", unset)
      for (const authorization of [undefined, "Bearer ", "Bearer undefined"]) {
        const response = await call(cronJob("news", 60, run), authorization)
        expect(response.status).toBe(503)
        expect(await response.json()).toEqual({
          error:
            "CRON_SECRET is not set, so no scheduled job can run. Add it to the project's settings on Vercel and deploy again.",
        })
      }
    }
    expect(run).not.toHaveBeenCalled()
  })

  it("answers in words when a job breaks, without a secret in them", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://owner:hunter2hunter2@db.test/main")
    const broken = cronJob("news", 60, () => {
      vi.advanceTimersByTime(1_500)
      return Promise.reject(
        new Error(
          `Could not reach postgres://owner:hunter2hunter2@db.test/main with ${SECRET}.`
        )
      )
    })
    const response = await call(broken, `Bearer ${SECRET}`)
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error:
        "The job stopped early. Could not reach [hidden] with [hidden]. The next run carries on.",
      tookMs: 1_500,
    })
  })

  it("answers before the function is cut off, even when a job never stops", async () => {
    const stuck = cronJob(
      "news",
      60,
      () => new Promise<JobReport<null>>(() => undefined)
    )
    const pending = call(stuck, `Bearer ${SECRET}`)
    let response: Response | null = null
    void pending.then((answer) => (response = answer))
    await vi.advanceTimersByTimeAsync(57_999)
    expect(response).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    const answered = await pending
    expect(answered.status).toBe(504)
    expect(await answered.json()).toEqual({
      error: "The job ran out of time. The next run carries on.",
      tookMs: 58_000,
    })
  })

  it("leaves no timer behind when the job answers in time", async () => {
    const quick = cronJob("news", 60, (tools) => Promise.resolve(report(tools)))
    await call(quick, `Bearer ${SECRET}`)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("keeps secrets out of a report as well", async () => {
    vi.stubEnv("KALSHI_API_KEY_ID", "0f0f0f0f-key-id")
    const leaky = cronJob("news", 60, (tools) =>
      Promise.resolve({
        ...report(tools),
        did: { words: "Kalshi refused the key 0f0f0f0f-key-id." },
      })
    )
    const response = await call(leaky, `Bearer ${SECRET}`)
    expect(await response.json()).toMatchObject({
      did: { words: "Kalshi refused the key [hidden]." },
    })
  })
})

describe("what a run leaves behind", () => {
  const failing = (why: string) =>
    cronJob("news", 60, (tools) =>
      Promise.resolve({ ...report(tools), failed: why })
    )
  let store: DocumentStore
  beforeEach(() => connect((store = memoryStore())))

  it("answers 500 with the whole report when the main task failed", async () => {
    const response = await call(
      failing("Nothing was saved."),
      `Bearer ${SECRET}`
    )
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({
      job: "test",
      did: { words: "fine" },
      failed: "Nothing was saved.",
    })
  })

  it("logs one line for a good run and one error for a failed one", async () => {
    await call(
      cronJob("news", 60, (tools) => Promise.resolve(report(tools))),
      `Bearer ${SECRET}`
    )
    expect(lineOf(log)).toMatchObject({
      event: "job_run",
      name: "news",
      status: 200,
      kalshi: { bulk: { asked: 0, refused: 0 }, quick: { asked: 0 } },
      did: { words: "fine" },
    })
    expect(logError).not.toHaveBeenCalled()

    log.mockClear()
    await call(failing(`Refused with ${SECRET}.`), `Bearer ${SECRET}`)
    expect(lineOf(logError)).toMatchObject({
      status: 500,
      failed: "Refused with [hidden].",
    })
    expect(log).not.toHaveBeenCalled()
  })

  it("logs a job that breaks and one that never stops, once each", async () => {
    await call(
      cronJob("news", 60, () => Promise.reject(new Error("Broken."))),
      `Bearer ${SECRET}`
    )
    expect(lineOf(logError)).toMatchObject({ status: 500 })

    logError.mockClear()
    const stuck = call(
      cronJob("news", 60, () => new Promise<JobReport<null>>(() => undefined)),
      `Bearer ${SECRET}`
    )
    await vi.advanceTimersByTimeAsync(58_000)
    expect((await stuck).status).toBe(504)
    expect(lineOf(logError)).toMatchObject({ status: 504 })
  })

  it("says nothing about somebody without the secret", async () => {
    await call(failing("Never run."), "Bearer something-else")
    expect(log).not.toHaveBeenCalled()
    expect(logError).not.toHaveBeenCalled()
    expect((await readRuns(store)).news).toBeNull()
  })

  it("keeps the time of the last good run when a later one fails", async () => {
    await call(
      cronJob("news", 60, (tools) => Promise.resolve(report(tools))),
      `Bearer ${SECRET}`
    )
    const good = { lastTs: NOW, goodTs: NOW, failed: null }
    expect((await readRuns(store)).news).toEqual(good)

    vi.setSystemTime(NOW + 60_000)
    await call(failing(`Refused with ${SECRET}.`), `Bearer ${SECRET}`)
    expect((await readRuns(store)).news).toEqual({
      lastTs: NOW + 60_000,
      goodTs: NOW,
      failed: "Refused with [hidden].",
    })
  })

  it("answers all the same when the run cannot be written down", async () => {
    connect({ ...store, read: () => new Promise(() => undefined) })
    const pending = call(
      cronJob("news", 60, (tools) => Promise.resolve(report(tools))),
      `Bearer ${SECRET}`
    )
    await vi.advanceTimersByTimeAsync(2_000)
    expect((await pending).status).toBe(200)
  })
})

describe("withoutSecrets", () => {
  const env = {
    CRON_SECRET: "cron-secret-value",
    DATABASE_URL: "postgres://user:password@host/db",
    BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_token",
    KALSHI_PRIVATE_KEY:
      "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIFirstLine\nSecondLineOfTheKey==\n-----END PRIVATE KEY-----",
    KALSHI_API_KEY_ID: "",
    NODE_ENV: "production-like",
    BOT_MAX_ORDER: "25",
    PGPASSWORD: "short",
  }

  it("hides every secret setting, whole or line by line", () => {
    expect(
      withoutSecrets(
        "cron-secret-value / postgres://user:password@host/db / vercel_blob_rw_token / SecondLineOfTheKey==",
        env
      )
    ).toBe("[hidden] / [hidden] / [hidden] / [hidden]")
    expect(withoutSecrets(env.KALSHI_PRIVATE_KEY, env)).not.toContain(
      "FirstLine"
    )
  })

  it("hides the recorder's second token and its webhook, and no other setting of the recorder", () => {
    const recorder = {
      RECORDER_SECOND_BLOB_TOKEN: "vercel_blob_rw_second_token",
      RECORDER_NOTIFY_URL: "https://hooks.example/a-secret-path",
      RECORDER_FAMILIES: "KXBTC15M",
      RECORDER_NOTIFY_URL_NOTE: "KXBTCD-and-more",
    }
    expect(
      withoutSecrets(
        "vercel_blob_rw_second_token / https://hooks.example/a-secret-path / KXBTC15M 2027-01-05T12 / KXBTCD-and-more",
        recorder
      )
    ).toBe("[hidden] / [hidden] / KXBTC15M 2027-01-05T12 / KXBTCD-and-more")
  })

  it("hides the owner's access key, and no setting that only begins like it", () => {
    const owner = {
      // Made up for this test. It opens nothing.
      OWNER_ACCESS_KEY: "a-made-up-access-key-for-this-test-0123456789",
      OWNER_ACCESS_KEY_NOTE: "set-in-december",
    }
    expect(
      withoutSecrets(
        "a-made-up-access-key-for-this-test-0123456789 / set-in-december",
        owner
      )
    ).toBe("[hidden] / set-in-december")
  })

  it("leaves ordinary words and other settings alone", () => {
    const text = "It ran production-like for 25 seconds. That was short."
    expect(withoutSecrets(text, env)).toBe(text)
    expect(withoutSecrets("", env)).toBe("")
  })
})

describe("readKey", () => {
  it("does without a key, and says so, when none is set", async () => {
    vi.stubEnv("KALSHI_API_KEY_ID", undefined)
    vi.stubEnv("KALSHI_PRIVATE_KEY", undefined)
    expect(await readKey()).toEqual({
      credentials: null,
      whyPolling: "There is no API key, so prices are read every few seconds.",
    })
  })

  it("never asks for a key that may trade", async () => {
    vi.stubEnv("KALSHI_API_KEY_ID", undefined)
    vi.stubEnv("KALSHI_PRIVATE_KEY", undefined)
    vi.stubEnv("KALSHI_TRADE_API_KEY_ID", "trade-key-id")
    vi.stubEnv("KALSHI_TRADE_PRIVATE_KEY", "not a key")
    expect((await readKey()).credentials).toBeNull()
  })
})
