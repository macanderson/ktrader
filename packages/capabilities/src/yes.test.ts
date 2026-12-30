import { describe, expect, it } from "vitest"

import { readAnswer } from "./yes"

const start = (side: "real" | "paper") => ({
  capability: "bot_start" as const,
  input: { side, minutes: null },
})

describe("a yes in the owner's own words", () => {
  it.each([
    "yes",
    "Yes!",
    "ok",
    "Go ahead, please.",
    "yes, do it",
    "I approve",
    "Yes, turn on the live money bot",
    "yes start the bot with real money",
    "sure, go ahead and start it",
  ])("takes %j", (message) => {
    expect(readAnswer(message, start("real"))).toBe("yes")
  })

  it.each([
    // The first instruction. It asks for the change and does not answer the request.
    "turn on the live money trade bot",
    "start the bot",
    "yes?",
    "yes, but only 5 contracts",
    "yes 100",
    "yes, start the paper bot",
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
    expect(readAnswer(message, start("real"))).not.toBe("yes")
  })

  it("keeps the two bots apart", () => {
    expect(readAnswer("yes, start the paper bot", start("paper"))).toBe("yes")
    expect(readAnswer("yes, start the live bot", start("paper"))).toBe(null)
  })
})

describe("a no", () => {
  it.each([
    "no",
    "No thanks.",
    "cancel that",
    "don't",
    "never mind",
    "no, do not start the bot",
  ])("takes %j", (message) => {
    expect(readAnswer(message, start("real"))).toMatch(/^no$|^$/)
  })
  it("leaves a no with a new wish to the model", () => {
    expect(readAnswer("no, make it 5 contracts", start("real"))).toBe(null)
  })
})
