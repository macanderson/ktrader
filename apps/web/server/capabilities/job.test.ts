import { describe, expect, it, vi } from "vitest"

import { ownAddress, startJob } from "./job"

const SECRET = "a-made-up-secret-for-the-jobs"
/** Set on purpose beside Vercel's own, which then win. */
const OURS = { KTRADER_ADDRESS: "https://api.ktrader.test" }

describe("the address that a job is started at", () => {
  it("is production's on Vercel, and none on a preview", () => {
    const PRODUCTION = {
      VERCEL: "1",
      VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "ktrader.test",
    }
    expect(ownAddress({ ...PRODUCTION, ...OURS })).toBe("https://ktrader.test")
    expect(
      ownAddress({ ...PRODUCTION, ...OURS, VERCEL_ENV: "preview" })
    ).toBeNull()
  })

  it("is this very server anywhere else, unless another is named", () => {
    expect(ownAddress({})).toBe("http://localhost:3000")
    expect(ownAddress({ PORT: "8080", KTRADER_ADDRESS: " " })).toBe(
      "http://localhost:8080"
    )
    expect(ownAddress({ KTRADER_ADDRESS: "https://api.ktrader.test/" })).toBe(
      "https://api.ktrader.test"
    )
  })
})

describe("starting a job", () => {
  const fine = () => vi.fn(() => Promise.resolve(new Response("{}")))

  it("asks the job's own address, with the secret", async () => {
    const fetch = fine()
    const answer = await startJob("news", { CRON_SECRET: SECRET }, fetch)
    expect(answer.ok).toBe(true)
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:3000/api/cron/news",
      expect.objectContaining({
        headers: { Authorization: `Bearer ${SECRET}` },
      })
    )
  })

  it("asks nobody for a job that this server does not run, and says why", async () => {
    const fetch = fine()
    for (const [job, KTRADER_JOBS] of [
      ["news", "off"],
      ["record", "on"],
    ] as const) {
      const answer = await startJob(
        job,
        { CRON_SECRET: SECRET, KTRADER_JOBS },
        fetch
      )
      expect(answer).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "not_here" },
      })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it("starts it at the server that runs the jobs when its own are off", async () => {
    const fetch = fine()
    const env = { ...OURS, CRON_SECRET: SECRET, KTRADER_JOBS: "off" }
    expect((await startJob("news", env, fetch)).ok).toBe(true)
    expect(fetch).toHaveBeenCalledWith(
      "https://api.ktrader.test/api/cron/news",
      expect.anything()
    )
  })

  it("passes on why the other server does not run it, and calls no such answer a failed run", async () => {
    const env = { ...OURS, CRON_SECRET: SECRET, KTRADER_JOBS: "off" }
    const answers = (status: number, body: string) =>
      startJob("record", env, () =>
        Promise.resolve(new Response(body, { status }))
      )
    expect(
      await answers(503, '{"reason":"not_here","error":"Only the recorder."}')
    ).toMatchObject({
      status: 409,
      refusal: { reason: "not_here", error: "Only the recorder." },
    })
    for (const [status, body] of [
      [503, '{"error":"CRON_SECRET is not set."}'],
      [503, "<html>"],
      [500, "{}"],
    ] as const)
      expect(await answers(status, body), body).toMatchObject({
        status: 502,
        refusal: { reason: "job_failed" },
      })
  })

  it("starts it at itself once it has taken the jobs over, whoever is still named", async () => {
    const fetch = fine()
    const env = { ...OURS, CRON_SECRET: SECRET, KTRADER_JOBS: "on" }
    expect((await startJob("news", env, fetch)).ok).toBe(true)
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:3000/api/cron/news",
      expect.anything()
    )
    expect(await startJob("record", env, fetch)).toMatchObject({ status: 409 })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
