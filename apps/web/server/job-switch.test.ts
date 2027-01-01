import { JOBS } from "@ktrader/live/jobs/runs"
import { describe, expect, it } from "vitest"

import { jobsElsewhere, RECORDERS_JOBS, whyNotHere } from "./job-switch"

const running = (env: Record<string, string>) =>
  JOBS.filter((job) => whyNotHere(job, env) === null)

describe("KTRADER_JOBS", () => {
  it("changes nothing where it is not set, as on Vercel", () => {
    expect(running({})).toEqual([...JOBS])
  })

  it("leaves recording and packing to the recorder when it is on", () => {
    expect(running({ KTRADER_JOBS: "on" })).toEqual(
      JOBS.filter((job) => !RECORDERS_JOBS.includes(job))
    )
    expect(whyNotHere("record", { KTRADER_JOBS: "on" })).toContain("recorder")
  })

  it("tells the health check the same on both of our servers, and nothing on Vercel", () => {
    expect(jobsElsewhere({})).toEqual([])
    expect(jobsElsewhere({ KTRADER_JOBS: "on" })).toEqual(RECORDERS_JOBS)
    expect(
      jobsElsewhere({
        KTRADER_JOBS: "off",
        KTRADER_ADDRESS: "http://jobs.ktrader.test:3000",
      })
    ).toEqual(RECORDERS_JOBS)
  })

  it("keeps every job off for anything else, also for a slip", () => {
    for (const setting of ["off", "", " ", "ON", "true", "1", "onn"])
      expect(running({ KTRADER_JOBS: setting }), setting).toEqual([])
    expect(whyNotHere("minute", { KTRADER_JOBS: "off" })).toContain(
      "Set KTRADER_JOBS to on"
    )
  })

  it("never tells the server beside the one with the jobs to switch them on too", () => {
    const why = whyNotHere("minute", {
      KTRADER_JOBS: "off",
      KTRADER_ADDRESS: "http://jobs.ktrader.test:3000",
    })
    expect(why).toContain("Another server runs the scheduled jobs.")
    expect(why).not.toContain("KTRADER_JOBS")
  })
})
