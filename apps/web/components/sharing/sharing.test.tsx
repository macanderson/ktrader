import { DOLLAR } from "@ktrader/core/units"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import type {
  SharedBot,
  SharedShown,
  SharingShown,
  ToldResult,
} from "@/lib/sharing/api"
import { RISK, SIMULATED_NOTICE } from "@/lib/sharing/words"

import { SharedPage } from "./shared-view"
import { SharingList } from "./sharing-settings"

const words = (view: React.ReactElement): string =>
  renderToStaticMarkup(view)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")

const NONE: ToldResult = { trades: 0, days: 0, sure: "none", onTen: null }
const RESULTS = {
  asOfTs: Date.UTC(2026, 11, 30, 17),
  contracts: "Bitcoin",
  test: {
    ...{ trades: 812, days: 70, sure: "could_be_luck" as const },
    onTen: { average: 0.4 * DOLLAR, low: -0.1 * DOLLAR, high: 0.9 * DOLLAR },
  },
  paper: NONE,
  real: NONE,
}
const SHOWN: SharedShown = {
  strategies: [
    {
      ...{ id: "0123456789abcdef", name: "Calm river" },
      explanation: "It waits until the price has settled.",
      results: RESULTS,
    },
  ],
  bot: null,
  whyNotNow: null,
  realMoneyNeeds: ["A key of your own."],
  start: { account: 100 * DOLLAR, careful: 20 * DOLLAR, least: 5 * DOLLAR },
}
const BOT: SharedBot = {
  ...{ name: "Calm river", id: "0123456789abcdef", startedTs: 0 },
  ...{ mostToLose: 20 * DOLLAR, state: "on", holds: 1 },
  money: { worth: 101 * DOLLAR, made: DOLLAR, atRisk: 2 * DOLLAR },
}
const page = (more: Partial<SharedShown> = {}): string =>
  words(
    <SharedPage
      shown={{ ...SHOWN, ...more }}
      problem={null}
      onChanged={() => undefined}
    />
  )

it("tells a user what it made, how sure that is, and that they can lose", () => {
  const text = page()
  expect(text).toContain("It waits until the price has settled.")
  expect(text).toContain("it made $0.40 on average")
  expect(text).toContain("Luck alone can look like this.")
  expect(text).toContain("Nobody knows yet")
  expect(text).toContain(RISK)
  // The rule of the CFTC asks for the notice beside the numbers.
  expect(text).toContain(SIMULATED_NOTICE)
  expect(text).not.toContain("Your bot")
})

it("has one stop button while a bot runs, and none once it is off", () => {
  const stops = (text: string) => text.match(/ Stop /g)?.length ?? 0
  expect(stops(page({ bot: BOT }))).toBe(1)
  expect(stops(page({ bot: { ...BOT, state: "off" } }))).toBe(0)
})

it("says in plain words that sharing ended, and still lets the bot be stopped", () => {
  const text = page({
    strategies: [],
    bot: { ...BOT, id: null, state: "ended" },
  })
  expect(text).toContain("No longer shared")
  expect(text).toContain("Your bot buys nothing new.")
  expect(text).toContain("It has 1 open trade.")
  expect(text).toContain(" Stop ")
})

it("says what to do when nothing is shared yet", () => {
  expect(page({ strategies: [] })).not.toContain("Start this strategy")
})

it("shows the super user what is missing beside a strategy, and who has it", () => {
  const shown: SharingShown = {
    rows: [
      {
        ...{ strategy: "river@1", title: "River 1", group: "River" },
        ...{ scores: null, unscored: "No test has scored it" },
        ...{ results: RESULTS, offer: null, usedBy: [] },
      },
      {
        ...{ strategy: "river@2", title: "River 2", group: "River" },
        ...{ scores: { profit: 71, safety: 64 }, unscored: "" },
        results: RESULTS,
        offer: {
          ...{ name: "Calm river", explanation: "It waits." },
          ...{ isForAll: false, users: ["anna"] },
        },
        usedBy: [{ userId: "anna", name: "Anna", isOn: true, holds: 0 }],
      },
    ],
    users: [{ userId: "anna", name: "Anna" }],
    problems: ["The live results could not be read."],
  }
  const text = words(
    <SharingList
      shown={shown}
      problem={null}
      onChanged={() => Promise.resolve()}
    />
  )
  expect(text).toMatch(/River 1 Not shared/)
  expect(text).toContain("No test has scored it")
  expect(text).toMatch(/River 2 Anna/)
  expect(text).toContain("1 user trades it")
  expect(text).toMatch(/71.*64/)
  expect(text).toContain("The live results could not be read.")
})
