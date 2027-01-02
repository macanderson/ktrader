import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { describe, expect, it } from "vitest"

import { followSwitch } from "./switch"

const settled = async (): Promise<void> => {
  await new Promise((go) => setImmediate(go))
}

function stage(answers: () => Promise<boolean>) {
  const clock = new StepClock(0)
  const happened: string[] = []
  const stop = followSwitch({
    isOn: answers,
    start: async () => {
      happened.push("start")
      return Promise.resolve({
        stop: async () => {
          happened.push("stop")
          return Promise.resolve()
        },
      })
    },
    clock: { now: clock.now, ...clock.timers },
    log: () => undefined,
  })
  return { clock, happened, stop }
}

describe("the switch", () => {
  it("is off until somebody turns it on, and then off again", async () => {
    let isOn = false
    const { clock, happened } = stage(async () => Promise.resolve(isOn))
    await settled()
    clock.runUntil(60_000)
    await settled()
    expect(happened).toEqual([])
    isOn = true
    clock.runUntil(90_000)
    await settled()
    clock.runUntil(120_000)
    await settled()
    expect(happened).toEqual(["start"])
    isOn = false
    clock.runUntil(150_000)
    await settled()
    expect(happened).toEqual(["start", "stop"])
  })

  it("leaves everything as it is while the store does not answer", async () => {
    let isBroken = false
    const { clock, happened } = stage(async () =>
      isBroken ? Promise.reject(new Error("down")) : Promise.resolve(true)
    )
    await settled()
    isBroken = true
    clock.runUntil(60_000)
    await settled()
    expect(happened).toEqual(["start"])
  })

  it("saves what was found when the process ends", async () => {
    const { happened, stop } = stage(async () => Promise.resolve(true))
    await settled()
    await stop()
    expect(happened).toEqual(["start", "stop"])
  })
})
