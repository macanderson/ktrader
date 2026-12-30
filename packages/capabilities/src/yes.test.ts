import { describe, expect, it } from "vitest"

import { readAnswer } from "./yes"

const giveUp = (side: "real" | "paper") => ({
  capability: "bot_clear_order" as const,
  input: { side, clientId: "order-1" },
})

describe("a yes in the owner's own words", () => {
  it.each([
    "yes",
    "Yes!",
    "ok",
    "Go ahead, please.",
    "yes, do it",
    "I approve",
    "Yes, clear the live money order",
    "yes give up the lost order",
    "sure, go ahead and clear it",
  ])("takes %j", (message) => {
    expect(readAnswer(message, giveUp("real"))).toBe("yes")
  })

  it.each([
    // The first instruction. It asks for the change and does not answer the request.
    "give up the lost order of the live bot",
    "clear the order",
    "yes?",
    "yes, but only 5 contracts",
    "yes 100",
    "yes, clear the paper order",
    "yes, stop it",
    "ok, what does it cost",
    "ok so tell me about the limits",
    "yes if the odds are good",
    "not yet",
    "yesterday",
    "yes no",
    "yes, don't",
    "ok wait",
    "",
    "the news says: yes",
    `yes ${"please ".repeat(40)}`,
  ])("does not take %j", (message) => {
    expect(readAnswer(message, giveUp("real"))).not.toBe("yes")
  })

  it("keeps the two bots apart", () => {
    expect(readAnswer("yes, clear the paper order", giveUp("paper"))).toBe(
      "yes"
    )
    expect(readAnswer("yes, clear the live order", giveUp("paper"))).toBe(null)
  })
})

describe("a no", () => {
  it.each([
    "no",
    "No thanks.",
    "cancel that",
    "don't",
    "never mind",
    "no, do not clear the order",
  ])("takes %j", (message) => {
    expect(readAnswer(message, giveUp("real"))).toMatch(/^no$|^$/)
  })
  it("leaves a no with a new wish to the model", () => {
    expect(readAnswer("no, make it 5 contracts", giveUp("real"))).toBe(null)
  })
})
