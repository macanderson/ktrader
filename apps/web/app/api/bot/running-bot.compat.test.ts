/**
 * A merge replaces this web app at once, and the bots on the server keep their version
 * until their owner moves them. So the web app has to work beside an older bot. Here
 * that is the bot of 29 December 2026, with the documents that its own code left in the
 * middle of a run: `@ktrader/db/testing/running-bot`.
 *
 * `apps/bot/src/running-bot.compat.test.ts` is about the time after the move.
 */
import { knowsOpenEnds, knowsShares } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { engineNeeded } from "@ktrader/core/strategy/version"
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
  })
  if (!parsed.ok) throw new Error(JSON.stringify(parsed))
  return {
    kind: "money",
    money: parsed.money,
    limits: parsed.limits,
    newAccount: false,
  }
}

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
        // That bot has the first engine, and its status does not name one.
        if (engineNeeded(rule) > 1) {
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
