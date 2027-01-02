/**
 * A merge replaces this web app at once, and the bots on the server keep their version
 * until their owner moves them. So the web app has to work beside an older bot. Here
 * that is the bot of 29 December 2026, with the documents that its own code left in the
 * middle of a run: `@ktrader/db/testing/running-bot`.
 *
 * `apps/bot/src/running-bot.compat.test.ts` is about the time after the move.
 */
import {
  behaviourChecksum,
  defaultPlan,
  knowsOpenEnds,
  knowsMoveCash,
  knowsShares,
  planFor,
  ruleChecksum,
} from "@ktrader/core"
import {
  bestFor,
  findVersion,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import { engineNeeded } from "@ktrader/core/strategy/version"
import { followsChanges } from "@ktrader/core/rule"
import { type DocumentStore, memoryStore } from "@ktrader/db"
import {
  isReadByOlderBot,
  leaveDocuments,
  runningPaperBot,
  runningRealBot,
} from "@ktrader/db/testing/running-bot"
import { describe, expect, it } from "vitest"

import type { BotCommand } from "../../bot/api"
import { moneyTexts, parseMoney, settingsNow } from "../../bot/money"
import { readSetupTests } from "../../bot/setup-tests"
import { setupWords } from "../../bot/setup-words"
import type { BotOwner } from "../../bot/side"
import {
  type BotTools,
  readAccounts,
  readActivity,
  readBot,
  readHistory,
  sendCommand,
} from "./service"

const PAPER: BotOwner = { userId: "owner", role: "owner" }
const REAL: BotOwner = { ...PAPER, side: "real" }
const HOUR = 3_600_000

/** The web app beside a bot that has just left the documents of its run. */
async function beside(side: "paper" | "real") {
  const store: DocumentStore = { ...memoryStore(), kind: "blob" }
  const bot = side === "real" ? runningRealBot() : runningPaperBot()
  await leaveDocuments(store, bot)
  let ids = 0
  const tools: BotTools = {
    sample: null,
    viewer: side === "real" ? REAL : PAPER,
    caller: "person",
    store,
    openDb: () => Promise.resolve(null),
    commit: "a".repeat(40),
    now: () => bot.leftAt + 1_000,
    newId: () => `command-${++ids}`,
  }
  const name =
    side === "real" ? "bot/owner/real/control.json" : "bot/owner/control.json"
  /** The commands as the older bot finds them in the store. */
  const commands = async (): Promise<Record<string, unknown>> => {
    const found = await store.read(name)
    if (found === null) throw new Error(`${name} is gone.`)
    return JSON.parse(new TextDecoder().decode(found.body)) as Record<
      string,
      unknown
    >
  }
  /** Every document with its version. */
  const everything = async () => {
    const { documents } = await store.list("", null)
    return Promise.all(
      documents.map(async (one) => [
        one.name,
        (await store.read(one.name))?.etag,
      ])
    )
  }
  return { tools, commands, everything }
}

/** The money form as the page opens it for this bot, sent as it is. */
async function formAsItOpens(tools: BotTools): Promise<BotCommand> {
  const answer = await readBot(tools)
  if (!answer.ok) throw new Error(JSON.stringify(answer.refusal))
  const { control, status } = answer.value
  const { money, limits } = settingsNow({ control })
  const parsed = parseMoney(moneyTexts(money, limits), {
    hasAccount: tools.viewer.side !== "real",
    mayBeOff: knowsOpenEnds(status),
    mayBeShare: knowsShares(status),
    mayMoveCash: tools.viewer.side === "real" && knowsMoveCash(status),
  })
  if (!parsed.ok) throw new Error(JSON.stringify(parsed))
  return {
    kind: "money",
    money: parsed.money,
    limits: parsed.limits,
    newAccount: false,
  }
}

/**
 * Every version that the bot of 29 December 2026 can run, with the names that its own
 * code gave: the hash that finds the version, and the two checksums that a run freezes
 * at its start. A bot that meets other names for its own rule opens nothing more.
 * `size-choices.test.ts` in `packages/core` has the same for rules of the owner's own
 * that name their size in dollars or by Kelly: no version of the catalog does.
 */
const PUBLISHED: [id: string, hash: string, r1: string, r2: string][] = [
  [
    "learned-odds@1",
    "96b946ffb3614b3db074536458454aa884fe0c2bca418c8a92e3245a29a1e984",
    "r1-1b6d588ca912fe0f84f8644cd82d",
    "r2-04c7d0bc0ab7890c60e148f3b7d5",
  ],
  [
    "learned-odds@2",
    "dc1abd46d44b5c7924a3f9269522153af750e3fa049a53223a7e572102f9fe18",
    "r1-0847eec978deb71d3b1611a67156",
    "r2-0cd07d82d526bb1366f9138b49d0",
  ],
  [
    "learned-odds@3",
    "6db706d8e986381b0986fe110af362b986afdbfbbb518c39e4c602747e516b68",
    "r1-1283cd2029a5481415563c7d9019",
    "r2-0885ace610b3a319de4af6233935",
  ],
  [
    "learned-odds@4",
    "03c805ae7066ae932ea7ff731b77930e91137ec1a15d55e26d51beab657da2b4",
    "r1-0777cd13f675da1e3104c1d205a5",
    "r2-1724da593b413819f51f21781cef",
  ],
  [
    "patient-favorite@1",
    "7290aaab32c73bbb6f0539bfaf9b9cf6a8631f71a52a30e235c11cc57bee5f76",
    "r1-08edf12cac8474089108ecd39002",
    "r2-06d720c7d176e818357c6196a2d2",
  ],
]

it.each(PUBLISHED)(
  "keeps %s as it was published, under the names that a run froze with it",
  (id, hash, r1, r2) => {
    const version = findVersion(id)
    if (version === null) throw new Error(`${id} is gone from the catalog.`)
    expect([
      version.hash,
      ruleChecksum(version.rule),
      behaviourChecksum(version.rule),
    ]).toEqual([hash, r1, r2])
  }
)

describe.each(["paper", "real"] as const)(
  "beside a bot of 29 December 2026 that runs, on the %s side, the web app",
  (side) => {
    it("shows the run, the settings, and the log, and writes nothing while it does", async () => {
      const { tools, commands, everything } = await beside(side)
      expect(isReadByOlderBot(await commands())).toBe(true)
      const before = await everything()
      const answer = await readBot(tools)
      expect(answer).toMatchObject({
        ok: true,
        value: {
          controlProblem: null,
          lost: [],
          permission: { ok: true },
          planProblem: null,
          status: { state: "running" },
        },
      })
      const history = await readHistory(tools, {
        check: "all",
        run: null,
        before: null,
      })
      expect(history).toMatchObject({
        ok: true,
        value: { check: { ok: true } },
      })
      expect(await readActivity(tools)).toMatchObject({ ok: true })
      const other = { ...tools, viewer: side === "real" ? PAPER : REAL }
      expect(await readAccounts(tools, other)).toMatchObject({ ok: true })
      expect(await everything()).toEqual(before)
    })

    it.each<[string, (tools: BotTools) => Promise<BotCommand> | BotCommand]>([
      ["the money form saved as it opens", formAsItOpens],
      [
        "other limits",
        async (tools) => {
          const answer = await readBot(tools)
          if (!answer.ok) throw new Error("The commands could not be read.")
          const { limits } = answer.value.control
          return {
            kind: "limits",
            limits: { ...limits, maxMarketLoss: 9_000_000 },
          }
        },
      ],
      ["a start with no end", () => ({ kind: "arm", forMs: null })],
      ["a start for an hour", () => ({ kind: "arm", forMs: HOUR })],
    ])("lets the run go on after %s", async (_name, command) => {
      const { tools, commands } = await beside(side)
      const before = await commands()
      expect(await sendCommand(tools, await command(tools))).toMatchObject({
        ok: true,
      })
      const after = await commands()
      expect(isReadByOlderBot(after)).toBe(true)
      // The run ends when one of these changes.
      expect(after).toMatchObject({
        enabled: true,
        mode: before.mode,
        plan: before.plan,
      })
    })

    it.each([
      ["a stop", { kind: "stop" }],
      ["a stop that sells", { kind: "stop", sells: true }],
    ] as const)("switches it off with %s", async (_name, command) => {
      const { tools, commands } = await beside(side)
      expect(await sendCommand(tools, command)).toMatchObject({ ok: true })
      const after = await commands()
      expect(isReadByOlderBot(after)).toBe(true)
      expect(after).toMatchObject({ enabled: false })
    })

    it.each(STRATEGY_VERSIONS.map((version) => [version.id, version] as const))(
      "gives it %s when it can trade that, and otherwise leaves its run alone and says to update the bot first",
      async (id, { rule }) => {
        const { tools, commands } = await beside(side)
        const before = await commands()
        const answer = await sendCommand(tools, {
          kind: "assign",
          strategy: `version:${id}`,
        })
        const after = await commands()
        expect(isReadByOlderBot(after)).toBe(true)
        if (side === "real" && followsChanges(rule)) {
          // No bot with real money gets it, however new that bot is.
          expect(answer).toMatchObject({
            ok: false,
            refusal: {
              reason: "bad_plan",
              error: expect.stringContaining("trades on paper only"),
            },
          })
          expect(after).toEqual(before)
          // That bot has the first engine, and its status does not name one.
        } else if (engineNeeded(rule) > 1) {
          expect(answer).toMatchObject({
            ok: false,
            refusal: {
              reason: "old_bot",
              error: expect.stringContaining("Update the bot first"),
            },
          })
          expect(after).toEqual(before)
        } else {
          expect(answer).toMatchObject({ ok: true })
          expect(after).toMatchObject({ enabled: true, plan: { rule } })
        }
      }
    )

    it("writes no share of the account and no setting of the edge for it", async () => {
      const { tools, commands } = await beside(side)
      const before = await commands()
      const form = await formAsItOpens(tools)
      if (form.kind !== "money")
        throw new Error("The form sends money settings.")
      for (const extra of [
        { shares: { maxTrade: 0.1 } },
        { edge: { follows: false, priorOrders: 1_000, halfLifeDays: 60 } },
        // A paper bot has no such setting at all.
        ...(side === "real" ? [{ moveCash: false }] : []),
      ]) {
        const answer = await sendCommand(tools, {
          ...form,
          money: { ...form.money, ...extra },
        })
        expect(answer).toMatchObject({
          ok: false,
          refusal: { reason: "old_bot" },
        })
      }
      expect(await commands()).toEqual(before)
    })
  }
)

describe("our best setup beside a paper bot of 29 December 2026", () => {
  it("offers a strategy that this bot can trade, and starts it over in commands that it reads", async () => {
    const { tools, commands } = await beside("paper")
    const answer = await readBot(tools)
    const best = answer.ok ? bestFor(answer.value.status) : null
    if (best === null) throw new Error("There is nothing to offer.")
    expect(
      await sendCommand(tools, {
        kind: "start_over",
        strategy: `version:${best.version.id}`,
      })
    ).toMatchObject({ ok: true })
    const after = await commands()
    expect(isReadByOlderBot(after)).toBe(true)
    expect(after).toMatchObject({
      enabled: true,
      armedUntil: null,
      mode: "paper",
      plan: { rule: best.version.rule },
      money: { bankroll: 100_000_000, openedTs: tools.now() },
    })
  })
})

describe("our best setup beside the bot with real money of 29 December 2026", () => {
  it("writes nothing before its button is pressed, and then the strategy alone, in commands that this bot reads", async () => {
    const { tools, commands, everything } = await beside("real")
    const before = await commands()
    const documents = await everything()
    // What the page does to show the card.
    const answer = await readBot(tools)
    const tests = await readSetupTests(tools)
    if (!answer.ok) throw new Error(JSON.stringify(answer.refusal))
    const choices = setupWords(answer.value, tools.now(), tests)?.choices ?? []
    expect(await everything()).toEqual(documents)
    // This bot trades one strategy at a time, so it is offered no more than that.
    const [choice, ...others] = choices
    if (choice?.command.kind !== "assign")
      throw new Error("There is nothing to assign.")
    expect(others).toEqual([])
    expect(await sendCommand(tools, choice.command)).toMatchObject({ ok: true })
    const after = await commands()
    expect(isReadByOlderBot(after)).toBe(true)
    const rule = bestFor(answer.value.status)?.version.rule
    expect(after).toEqual({
      ...before,
      plan: { ...planFor(rule ?? defaultPlan().rule) },
      revision: tools.now(),
      updatedTs: tools.now(),
    })
  })
})
