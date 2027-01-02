/**
 * On which bot a press of a suggestion arrives, from the page and from `strategies_list`: with two
 * bots on real money, with the same strategy on paper, with a plan that changed since, and with a
 * bot that has no strategy or is on the paper run. Ethereum and Solana, because an agent reads no
 * sealed day of Bitcoin.
 */
import { type ListedBot, OLD_BOTS } from "@ktrader/core/bots/list"
import { PAPER_RUN_PLAN } from "@ktrader/core/go-live/paper-run"
import { findVersion, STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import {
  armBot,
  assignSet,
  botFolder,
  changeBotList,
  ownerOfBot,
  readBotControl,
  startPaperRun,
} from "@ktrader/db"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { invokeWithWhy as invoke } from "../../server/testing/invoke"
import { NOW, OWNER, testTools } from "../../server/testing/tools"
import { type BotTools, sendCommand } from "../api/bot/service"
import { onList } from "../api/bot/tools"
import { PATHS } from "../bot/api"
import type { BotSide } from "../bot/side"
import { asksBeforeMove, Proposals, sendProposal } from "./actions"
import { hashOf } from "./hash"
import { readEverything } from "./load"
import { type Proposal, runEndedBy } from "./proposals"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))
// Open, so that the cards are drawn.
vi.mock("@ktrader/ui/kit/folded", () => ({
  Folded: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}))

const DAY = 86_400_000
const [ETHER, SOLANA, BITCOIN] = ["KXETH15M", "KXSOL15M", "KXBTC15M"] as const
const versionOf = (id: string) => {
  const found = findVersion(id)
  if (!found) throw new Error(`No version ${id} in the catalog.`)
  return found
}
const ON_DUTY = versionOf("learned-odds@4")
const BETTER = versionOf("learned-odds@12")

const listed = (id: string, name: string, more: Partial<ListedBot> = {}) => ({
  ...{ id, name, side: "paper" as const, series: null, share: null },
  ...{ version: null, createdTs: NOW - 9 * DAY, archivedTs: null },
  ...more,
})
const BOTS: readonly ListedBot[] = [
  ...OLD_BOTS,
  listed("b0000r", "Solana", { side: "real", series: SOLANA, share: 0 }),
  listed("b0000p", "Heron"),
]

let tools = testTools()
/** The address of each request that the page sent. */
let sent: string[] = []
beforeEach(async () => {
  tools = testTools()
  sent = []
  await changeBotList(tools.store, OWNER, () => [...BOTS])
  // The server of the page in this process: it takes the bot from the address, as `commands/route.ts` does.
  vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
    sent.push(address)
    const { pathname, searchParams } = new URL(address, "https://ktrader.test")
    if (pathname !== PATHS.commands) throw new Error(`Not asked: ${address}`)
    const bot = await onList(searchParams.get("bot") ?? "", tools.bot)
    const answer = bot.ok
      ? await sendCommand(
          { ...bot.value, caller: "person" },
          JSON.parse(init.body as string),
          "page"
        )
      : bot
    return answer.ok
      ? Response.json(answer.value)
      : Response.json(answer.refusal, { status: answer.status })
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const ownerOf = (id: string) => {
  const bot = BOTS.find((one) => one.id === id)
  if (!bot) throw new Error(`No bot ${id}.`)
  return ownerOfBot(OWNER, bot)
}
const controlOf = async (id: string) =>
  (await readBotControl(tools.store, ownerOf(id))).control
const controls = async () =>
  Object.fromEntries(
    await Promise.all(
      BOTS.map(async ({ id }) => [id, await controlOf(id)] as const)
    )
  )

/** Gives a bot one strategy on one series. */
const assign = (id: string, series: string, { rule } = ON_DUTY, share = 0.5) =>
  assignSet(tools.store, ownerOf(id), NOW - DAY, [
    { id: "one", rule, markets: [{ series, share, grows: true }] },
  ])
/** Made-up tests in which each version won more of its trades than the one before it. */
const tested = (series: string, versions: readonly { hash: string }[]) =>
  saveStrategies(tools.store, OWNER, series, {
    through: NOW,
    versions: versions.map(({ hash }, n) => ({
      ...{ hash, from: NOW - 30 * DAY },
      days: sampleDays(NOW, 30, 20, 7_000, () => 15 + n),
    })),
  })

const read = async (caller: BotTools["caller"] = "person") => {
  const as = async (side: BotSide): Promise<BotTools> => ({
    ...(await tools.bot(side)),
    caller,
  })
  return readEverything({ paper: await as("paper"), real: await as("real") })
}
const proposalFor = (
  { proposals }: { proposals: Proposal[] },
  id: string
): Proposal => {
  const [found, ...more] = proposals.filter(({ bot }) => bot?.id === id)
  if (!found || more.length > 0) throw new Error(`Not one proposal for ${id}.`)
  return found
}
const asker = () => ({
  ...{ viewer: OWNER, tools, via: "mcp" as const, conversation: null },
})
interface Call {
  capability: "bot_assign_strategies"
  input: { bot: string }
}
/** The call that an agent gets for the suggestion of this bot. */
const callFor = async (id: string): Promise<Call> => {
  const answer = await invoke("strategies_list", {}, asker())
  if (!answer.ok || answer.value.kind !== "done") throw new Error("No list.")
  const { proposals } = answer.value.value as {
    proposals: { bot: string; toCarryOut: Call }[]
  }
  const found = proposals.find(({ bot }) => bot === id)
  if (!found) throw new Error(`An agent got no proposal for ${id}.`)
  return found.toCarryOut
}

describe("a press of a suggestion", () => {
  /** All four trade the same strategy. The real-money bot from before the list is on, the other one is stopped. */
  beforeEach(async () => {
    await assign("real", ETHER)
    await assign("b0000r", SOLANA, ON_DUTY, 0.25)
    await assign("paper", ETHER)
    await assign("b0000p", SOLANA)
    await armBot(tools.store, ownerOf("real"), NOW - DAY, null)
    for (const series of [ETHER, SOLANA])
      await tested(series, [ON_DUTY, BETTER])
  })

  /** The bot has the better version in the same place, and nothing else moved. */
  async function expectOnly(
    id: string,
    before: Awaited<ReturnType<typeof controls>>
  ) {
    const after = await controls()
    const was = before[id]?.plan
    if (was?.kind !== "set") throw new Error("The bot had no set.")
    expect(after[id]?.plan).toEqual({
      ...was,
      legs: was.legs.map((leg) => ({ ...leg, rule: BETTER.rule })),
    })
    // A stopped bot stays stopped.
    expect(after[id]?.enabled).toBe(before[id]?.enabled)
    expect({ ...after, [id]: null }).toEqual({ ...before, [id]: null })
  }

  it.each(BOTS.map(({ id }) => id))(
    "moves the bot %s alone, whatever the others trade",
    async (id) => {
      const before = await controls()
      const answer = await sendProposal(proposalFor(await read(), id))
      expect(answer).toMatchObject({ ok: true })
      expect(sent).toEqual([`${PATHS.commands}?bot=${id}`])
      await expectOnly(id, before)
    }
  )

  it.each(["real", "b0000r", "paper"])(
    "moves the bot %s alone when an agent carries it out",
    async (id) => {
      const before = await controls()
      const { capability, input } = await callFor(id)
      expect(input.bot).toBe(id)
      expect(await invoke(capability, input, asker())).toMatchObject({
        ok: true,
        value: { kind: "done" },
      })
      await expectOnly(id, before)
    }
  )

  it("is refused when the plan of that bot changed since, and moves nothing", async () => {
    const proposal = proposalFor(await read(), "b0000r")
    const { capability, input } = await callFor("b0000r")
    await assign("b0000r", SOLANA, versionOf("learned-odds@2"))
    const before = await controls()
    const answer = await sendProposal(proposal)
    expect(answer).toMatchObject({ ok: false })
    // The page shows what this bot trades now, and not the first one with real money.
    expect(answer.botNow?.control.plan).toEqual(before["b0000r"]?.plan)
    expect(await invoke(capability, input, asker())).toMatchObject({
      ok: false,
      status: 409,
    })
    expect(await controls()).toEqual(before)
  })

  it("goes to the bot whose id is its side when an older backend names none", async () => {
    for (const side of ["real", "paper"] as const) {
      const { bot, paperRunEnds, ...older } = proposalFor(await read(), side)
      expect([bot?.id, paperRunEnds]).toEqual([side, null])
      const before = await controls()
      expect(await sendProposal(older)).toMatchObject({ ok: true })
      await expectOnly(side, before)
    }
    expect(sent).toEqual(
      ["real", "paper"].map((id) => `${PATHS.commands}?bot=${id}`)
    )
  })
})

describe("a bot that nobody gave a strategy", () => {
  // What its plan reads as: another version of the default one is ahead on Bitcoin.
  const [other, byDefault] = [
    versionOf("learned-odds@1"),
    versionOf("learned-odds@5"),
  ]
  beforeEach(() => tested(BITCOIN, [byDefault, other]))

  it("gets no suggestion and no reason, for a person and for an agent", async () => {
    for (const caller of ["person", "agent"] as const) {
      const { proposals, noProposals, bots } = await read(caller)
      expect(bots.find(({ id }) => id === "b0000r")).toMatchObject({
        onDuty: [],
        reading: { control: { plan: null } },
      })
      const told = [...proposals, ...noProposals].map(({ bot }) => bot?.id)
      // The two bots from before the list start on the default one, so they get theirs.
      expect(new Set(told), caller).toEqual(new Set(["real", "paper"]))
    }
  })

  it("gets one once it has a strategy, and a reason when its strategy is lost", async () => {
    await assign("b0000r", SOLANA)
    await tested(SOLANA, [ON_DUTY, BETTER])
    await tools.store.write(
      `${botFolder(ownerOf("b0000p"))}control.json`,
      "{ not json"
    )
    const page = await read()
    expect(proposalFor(page, "b0000r").coins).toMatchObject([
      { name: "Solana" },
    ])
    expect(
      page.noProposals.filter(({ bot }) => bot?.id === "b0000p")
    ).toMatchObject([{ reason: "plan_lost" }])
  })
})

describe("a suggestion for a paper bot that is on the paper run", () => {
  const ENDS = "This ends the paper run, which cannot be taken up again"
  const frozen = STRATEGY_VERSIONS.find(
    ({ hash }) => hash === hashOf(PAPER_RUN_PLAN.rule)
  )
  const better = versionOf("learned-odds@1")
  const page = (proposals: Proposal[], paperRunEnds: string | null) =>
    renderToStaticMarkup(
      <Proposals {...{ proposals, paperRunEnds }} scores={{}} />
    )

  beforeEach(async () => {
    if (!frozen) throw new Error("The catalog lost the rule of the paper run.")
    await tested(BITCOIN, [frozen, better])
  })

  it("says that the move ends the run, by the name of the bot", async () => {
    await startPaperRun(tools.store, ownerOf("b0000p"), NOW, true)
    const { proposals, paperRunEnds } = await read()
    expect(paperRunEnds).toBeNull()
    const heron = proposalFor({ proposals }, "b0000p")
    expect(page([heron], paperRunEnds)).toContain(ENDS)
    expect(
      asksBeforeMove(heron, runEndedBy(heron, paperRunEnds))
    ).toMatchObject({
      title: "End the paper run?",
      text: expect.stringMatching(
        new RegExp(`^Heron is on the paper run, .*${ENDS}`)
      ) as string,
      yes: "End the run and move",
    })
  })

  it("says it of the main paper bot alone when that one is on it", async () => {
    await startPaperRun(tools.store, ownerOf("paper"), NOW, true)
    await assign("b0000p", BITCOIN, frozen)
    const { proposals, paperRunEnds } = await read()
    const main = proposalFor({ proposals }, "paper")
    const heron = proposalFor({ proposals }, "b0000p")
    expect(asksBeforeMove(main, runEndedBy(main, paperRunEnds)).text).toMatch(
      /^The paper bot is on the paper run/
    )
    expect(page([heron], paperRunEnds)).not.toContain(ENDS)
    expect(asksBeforeMove(heron, runEndedBy(heron, paperRunEnds))).toEqual({
      title: "Trade this version?",
      yes: "Move Heron",
      text: expect.stringContaining("for Heron. This is all") as string,
    })
    // An older backend says it once, for the main paper bot.
    const { paperRunEnds: _, bot: __, ...older } = main
    expect(page([older], paperRunEnds)).toContain(ENDS)
  })
})
