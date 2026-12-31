/** Each reason for which nothing is proposed, on the Strategies page and in `strategies_list`, from the same stored documents. */
import { DEFAULT_LIMITS, type Rule } from "@ktrader/core"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { assignSet, type DocumentStore, writeBotStatus } from "@ktrader/db"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { sendCommand } from "@/app/api/bot/service"
import { readStrategiesPage } from "@/app/strategies/load"
import type { NoProposalReason } from "@/app/strategies/no-proposal"
import { invoke } from "@/server/capabilities/invoke"
import { botStatus, NOW, OWNER, testTools } from "@/server/testing/tools"

import { StrategiesView } from "./strategies"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))
vi.mock("next/navigation", () => ({
  usePathname: () => "/strategies",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}))

const DAY = 86_400_000
const PAPER = { ...OWNER, side: "paper" as const }
const versionOf = (id: string) => {
  const found = findVersion(id)
  if (!found) throw new Error(`No version ${id} in the catalog.`)
  return found
}
const [ON_DUTY, BETTER, ALONE] = [
  versionOf("learned-odds@4"),
  versionOf("learned-odds@12"),
  versionOf("first-to-30@1"),
]
const OWN: Rule = { ...ON_DUTY.rule, cooldown: 123 }

let tools = testTools()
beforeEach(() => {
  tools = testTools()
})

/** Tests on a series in which the later one of the versions won more of its trades. */
const followed = (
  ids: readonly string[],
  { days = 30, series = "KXBTC15M" as const, late = 0, more = 1 } = {}
) =>
  saveStrategies(tools.store, OWNER, series, {
    through: NOW - late * DAY,
    versions: ids.map((id, n) => ({
      hash: versionOf(id).hash,
      from: NOW - days * DAY,
      days: sampleDays(NOW, days, 20, 7_000, () => 15 + n * more),
    })),
  })

const onDuty = (...legs: [id: string, rule: Rule, ...series: string[]][]) =>
  assignSet(
    tools.store,
    PAPER,
    NOW,
    legs.map(([id, rule, ...series]) => ({
      id,
      rule,
      markets: series.map((one) => ({ series: one, share: 0.5 })),
    }))
  )

/** The store without an answer for what these names begin with. */
const breaking = (store: DocumentStore, start: string): DocumentStore => ({
  ...store,
  read: (name) =>
    name.startsWith(start)
      ? Promise.reject(new Error("no answer"))
      : store.read(name),
})

interface Told {
  bot: string
  strategy?: string
  contracts?: string[]
  reason: NoProposalReason
  versions?: { compared: number; notCompared: number }
  why: string
}

/** Where the icon begins, in `line`. What follows is not in sight on the page. */
const ICON = "(i)"

/** What both say of the paper bot. */
async function told(): Promise<{ line: string; told: Told[] }> {
  const [paper, real] = await Promise.all([
    tools.bot("paper"),
    tools.bot("real"),
  ])
  const page = renderToStaticMarkup(
    <StrategiesView {...await readStrategiesPage({ paper, real })} />
  )
  const list = page.split('aria-label="Bots without a suggestion"')[1] ?? ""
  const line =
    list
      .split("</ul>")[0]
      ?.split("<li")
      .map((one) =>
        `<li${one}`
          .replace(/<div data-explain[^>]*>/g, ` ${ICON} `)
          .replace(/<[^>]*>/g, " ")
          .replace(/&#x27;/g, "'")
          .replace(/&quot;/g, '"')
          .replace(/\s+/g, " ")
          .trim()
      )
      .find((one) => one.includes("the paper bot")) ?? ""
  const answer = await invoke(
    "strategies_list",
    {},
    { viewer: OWNER, tools, via: "mcp", conversation: null }
  )
  if (!answer.ok || answer.value.kind !== "done")
    throw new Error(JSON.stringify(answer))
  const { noProposals } = answer.value.value as { noProposals: Told[] }
  return { line, told: noProposals.filter(({ bot }) => bot === "paper") }
}

describe("why nothing is proposed for a bot", () => {
  const cases: [
    NoProposalReason,
    words: string,
    set: () => Promise<unknown>,
    about?: Partial<Told>,
  ][] = [
    [
      "none_better",
      "The one version that could be compared did not do clearly better.",
      async () => {
        await followed([ON_DUTY.id, BETTER.id], { more: 0 })
        await onDuty(["btc", ON_DUTY.rule, "KXBTC15M"])
      },
      {
        strategy: "Learned odds 4",
        contracts: ["Bitcoin"],
        versions: { compared: 1, notCompared: expect.any(Number) as number },
      },
    ],
    [
      "too_few_days",
      "Too few shared days to compare: 13 of 28.",
      async () => {
        await followed([ON_DUTY.id, BETTER.id], { days: 14 })
        await onDuty(["btc", ON_DUTY.rule, "KXBTC15M"])
      },
    ],
    [
      "tests_too_old",
      "The last full day of the tests is more than 3 days back, so nothing can be compared.",
      async () => {
        // The other versions of the strategy have no test at all.
        await followed([ON_DUTY.id, BETTER.id], { late: 5 })
        await onDuty(["btc", ON_DUTY.rule, "KXBTC15M"])
      },
    ],
    [
      "no_other_version",
      "There is no other version that would fit.",
      () => onDuty(["btc", ALONE.rule, "KXBTC15M"]),
      { strategy: "First to 30¢ 1" },
    ],
    [
      "not_in_catalog",
      "A rule of your own has no other versions to compare it with.",
      () => onDuty(["btc", OWN, "KXBTC15M"]),
      { strategy: "A rule of your own" },
    ],
    [
      "no_series",
      "The bot's plan names no contracts for it, so there is no test to compare.",
      () => onDuty(["btc", ON_DUTY.rule]),
    ],
    [
      "bot_too_old",
      'Learned odds 12 did clearly better, but the bot on your server is too old for it. Update the bot first with "Move both bots" on the Bot page.',
      async () => {
        await followed([ON_DUTY.id, BETTER.id])
        await onDuty(["btc", ON_DUTY.rule, "KXBTC15M"])
        await writeBotStatus(tools.store, PAPER, {
          ...botStatus("paper"),
          engine: 1,
        })
      },
    ],
    [
      "unreadable",
      "The bot could not be read, so nobody can tell what it trades. Try again in a minute.",
      () => {
        const { store, bot } = tools
        tools.bot = async (side) => ({
          ...(await bot(side)),
          store: breaking(store, "bot/owner/control"),
        })
        return Promise.resolve()
      },
    ],
    [
      "plan_lost",
      "Its strategy is lost. Assign one again.",
      () => tools.store.write("bot/owner/control.json", "{ not json"),
    ],
    [
      "plan_lost",
      "Its strategy is lost. Assign one again.",
      // Another command wrote the damaged document again.
      async () => {
        await tools.store.write("bot/owner/control.json", "{ not json")
        await sendCommand(await tools.bot("paper"), {
          kind: "money",
          money: {
            bankroll: 2_000_000_000,
            sizing: { kind: "percent", percent: 3 },
            minTrade: 2_000_000,
            maxTrade: 40_000_000,
          },
          limits: DEFAULT_LIMITS,
          newAccount: false,
        })
      },
    ],
    [
      "tests_unread",
      "The tests could not be read. Try again in a minute.",
      () => {
        const { store, bot } = tools
        tools.bot = async (side) => ({
          ...(await bot(side)),
          store: breaking(store, "strategies/owner/KX"),
        })
        return Promise.resolve()
      },
    ],
  ]

  it.each(cases)(
    "says %s on the page and to an agent: %s",
    async (reason, words, set, about = {}) => {
      await set()
      const { line, told: found } = await told()
      expect(line).toContain(`No suggestion for the paper bot. ${words}`)
      expect(found).toHaveLength(1)
      expect(found[0]).toMatchObject({ reason, ...about })
      // "9 more cannot be compared yet." can follow.
      expect(found[0]?.why.startsWith(words)).toBe(true)
      expect(line).toContain(found[0]?.why)
    }
  )

  it("counts the reasons of a bot that has several, and lists each strategy behind the icon", async () => {
    await followed([ON_DUTY.id, BETTER.id], { more: 0 })
    await onDuty(
      ["btc", ON_DUTY.rule, "KXBTC15M"],
      ["alone", ALONE.rule, "KXBTC15M"],
      ["own", OWN, "KXETH15M", "KXSOL15M"]
    )
    const { line, told: found } = await told()
    expect(line).toContain(
      "No suggestion for the paper bot. Of 3 strategies: no better version among those compared so far for 1, nothing to compare for 2."
    )
    for (const words of [
      "Learned odds 4 on Bitcoin: The one version that could be compared",
      "First to 30¢ 1 on Bitcoin: There is no other version",
      "A rule of your own on Ethereum, Solana: A rule of your own has no",
    ])
      expect(line).toContain(words)
    expect(found.map(({ reason }) => reason)).toEqual([
      "none_better",
      "no_other_version",
      "not_in_catalog",
    ])
  })

  it("says it of the rest where one strategy has a proposal, and nothing where all have one", async () => {
    await followed([ON_DUTY.id, BETTER.id])
    await onDuty(["btc", ON_DUTY.rule, "KXBTC15M"])
    expect(await told()).toEqual({ line: "", told: [] })
    await onDuty(
      ["btc", ON_DUTY.rule, "KXBTC15M"],
      ["alone", ALONE.rule, "KXBTC15M"]
    )
    // One is left, so the line names it.
    expect((await told()).line).toContain(
      "No suggestion for First to 30¢ 1 on Bitcoin, which the paper bot trades. There is no other version"
    )
    await onDuty(
      ["btc", ON_DUTY.rule, "KXBTC15M"],
      ["alone", ALONE.rule, "KXBTC15M"],
      ["eth", ALONE.rule, "KXETH15M"]
    )
    const { line } = await told()
    expect(line).toContain(
      "No suggestion for the other strategies of the paper bot. There is no other version that would fit."
    )
    expect(line).toContain(
      "(i) First to 30¢ 1 on Bitcoin; First to 30¢ 1 on Ethereum: There is no other version that would fit."
    )
  })

  it("keeps what has to be done in sight beside other reasons", async () => {
    await followed([ON_DUTY.id, BETTER.id])
    await onDuty(
      ["btc", ON_DUTY.rule, "KXBTC15M"],
      ["alone", ALONE.rule, "KXBTC15M"]
    )
    await writeBotStatus(tools.store, PAPER, {
      ...botStatus("paper"),
      engine: 1,
    })
    const { line } = await told()
    const [inSight, behind] = line.split(ICON)
    expect(inSight).toContain(
      'Of 2 strategies: the bot is too old for a better version of 1, nothing to compare for 1. Learned odds 4 on Bitcoin: Learned odds 12 did clearly better, but the bot on your server is too old for it. Update the bot first with "Move both bots" on the Bot page.'
    )
    expect(behind?.trim()).toBe(
      "First to 30¢ 1 on Bitcoin: There is no other version that would fit."
    )
  })
})
