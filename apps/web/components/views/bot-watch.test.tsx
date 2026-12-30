import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import type { BotWatch, WatchedSign } from "@/app/bot/api"

import { WatchPanel } from "./bot-watch"

const words = (watch: BotWatch | null): string =>
  renderToStaticMarkup(<WatchPanel watch={watch} />)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")

const sign: WatchedSign = {
  stage: "watching",
  wayToAlarm: 0.2,
  inDoubt: false,
  rangAt: null,
  read: 90,
  refused: 0,
}
const NONE: BotWatch = {
  falseAlarmsAYear: 1,
  dividedAmong: 4,
  strategies: [],
  gaps: [],
  waits: [],
  problems: [],
}

it("shows both signs of a strategy in words", () => {
  const text = words({
    ...NONE,
    strategies: [
      {
        key: "a",
        strategy: "Learned odds",
        contracts: "Ethereum's 15-minute windows",
        results: { ...sign, stage: "cannot" },
        odds: { ...sign, inDoubt: true },
        roundsToSee: 1_400,
      },
    ],
    waits: ["Bitcoin's 15-minute windows"],
    problems: ["One document is damaged."],
  })
  expect(text).toMatch(
    /Learned odds Ethereum's 15-minute windows Not for this strategy In doubt 20% of the way to one 90 about 1,400 rounds/
  )
  expect(text).toContain(
    "The watch does not read Bitcoin's 15-minute windows yet."
  )
  expect(text).toContain("One document is damaged.")
})

it("says what is missing", () => {
  expect(words(NONE)).toContain("No round of this bot read yet")
  expect(words(null)).toContain("The signs could not be read")
})
