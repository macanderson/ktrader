import { JOBS } from "@ktrader/live/jobs/runs"
import { describe, expect, it } from "vitest"

import { RECORDERS_JOBS, whyNotHere } from "./job-switch"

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

  it("keeps every job off for anything else, also for a slip", () => {
    for (const setting of ["off", "", " ", "ON", "true", "1", "onn"])
      expect(running({ KTRADER_JOBS: setting }), setting).toEqual([])
    expect(whyNotHere("minute", { KTRADER_JOBS: "off" })).toContain(
      "Set KTRADER_JOBS to on"
    )
  })
})
