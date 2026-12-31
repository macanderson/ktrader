import type { DocumentStore } from "@ktrader/db"
import type { JobsHealth } from "@ktrader/live/jobs/health"
import { saveRun } from "@ktrader/live/jobs/runs"
import { blobLike } from "@ktrader/live/jobs/testing/market"
import { describe, expect, it, vi } from "vitest"

import { createHealth } from "./health"

vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))

const NOW = Date.UTC(2026, 11, 28, 17, 2)

const ask = (store: DocumentStore): Promise<Response> =>
  createHealth({
    store: () => store,
    viewer: () => Promise.resolve({ userId: "owner", role: "owner" }),
    env: {},
    now: () => NOW,
  })()

describe("GET /api/jobs/health", () => {
  it("names a job that is late, with a status a monitor understands", async () => {
    const store = blobLike()
    await saveRun(store, "minute", { ts: NOW - 60_000, failed: null })
    await saveRun(store, "news", { ts: NOW - 60 * 60_000, failed: null })
    const response = await ask(store)
    expect(response.status).toBe(503)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const health = (await response.json()) as JobsHealth
    expect(health.ok).toBe(false)
    expect(health.late).toContain("news")
    expect(health.jobs.news?.isLate).toBe(true)
    expect(health.jobs.minute?.isLate).toBe(false)
  })

  it("does not wait for the recorder's jobs where the recorder does them", async () => {
    const store = blobLike()
    const lateWith = async (env: Record<string, string>) => {
      const response = await createHealth({
        store: () => store,
        viewer: () => Promise.resolve({ userId: "owner", role: "owner" }),
        env,
        now: () => NOW,
      })()
      return ((await response.json()) as JobsHealth).late
    }
    // Until the switch Vercel does them, and this server only reads what it wrote down.
    for (const env of [{}, { KTRADER_JOBS: "off" }] as Record<string, string>[])
      expect(await lateWith(env)).toEqual(
        expect.arrayContaining(["news", "record", "pack"])
      )
    // Machine a runs the jobs and b names it. The load balancer asks either.
    for (const env of [
      { KTRADER_JOBS: "on" },
      { KTRADER_JOBS: "off", KTRADER_ADDRESS: "http://jobs.ktrader.test:3000" },
    ] as Record<string, string>[]) {
      const late = await lateWith(env)
      expect(late).toContain("news")
      for (const job of ["record", "pack"]) expect(late).not.toContain(job)
    }
  })

  it("answers in words, without a secret, when the store is away", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "a-made-up-token-for-this-test")
    try {
      const response = await ask({
        ...blobLike(),
        read: () =>
          Promise.reject(new Error("Refused a-made-up-token-for-this-test.")),
      })
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({
        ok: false,
        problems: ["The jobs' records could not be read. Refused [hidden]."],
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
