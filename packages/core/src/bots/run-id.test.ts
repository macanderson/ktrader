import { describe, expect, it } from "vitest"

import { newClientId } from "../risk/order-machine"
import { botOfRun, newRunId } from "./run-id"

const NOW = Date.UTC(2026, 11, 30)

describe("the id of a run", () => {
  it("is what it always was for the two old bots", () => {
    expect(newRunId(true, NOW)).toBe(`m${NOW.toString(36)}`)
    expect(newRunId(false, NOW)).toBe(`r${NOW.toString(36)}`)
  })

  it("differs for two bots that start in the same moment, and says which bot it is", () => {
    const one = newRunId(true, NOW, "b00001")
    const two = newRunId(true, NOW, "b00002")
    expect(one).not.toBe(two)
    expect(botOfRun({ id: one, mode: "live" })).toBe("b00001")
    expect(botOfRun({ id: two, mode: "live" })).toBe("b00002")
    expect(botOfRun({ id: newRunId(false, NOW), mode: "paper" })).toBe("paper")
    expect(botOfRun({ id: newRunId(true, NOW), mode: "demo" })).toBe("paper")
  })

  it("never takes the time of an old run for a bot", () => {
    // Its last six characters read like the id of a bot.
    const ts = Number.parseInt("mjb00001", 36)
    expect(botOfRun({ id: newRunId(false, ts), mode: "paper" })).toBe("paper")
    // From when one bot traded either, so the letter says nothing about the money.
    expect(botOfRun({ id: newRunId(false, ts), mode: "live" })).toBe("real")
  })

  it("leaves room for the longest order id", () => {
    const run = newRunId(true, NOW, "b00001")
    expect(
      newClientId(`${run}-abcdefgh`, "KXBTCD-26DEC3017-T108249.99", 99_999)
    ).toContain(run)
  })
})
