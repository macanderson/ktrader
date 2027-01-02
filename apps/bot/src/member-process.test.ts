/** The paper bot of a member: nothing but what is shared with them, no key, and no trace of the owner. */
import { describe, expect, it, vi } from "vitest"

import type { Rule } from "@ktrader/core"
import { openPositions } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import type { AccountViewer, BotOwner } from "@ktrader/db"
import { changeBotControl, readBotState, readBotStatus } from "@ktrader/db"
import { OLD_BOTS } from "@ktrader/core/bots/list"
import { ensureSchema } from "@ktrader/db/client"
import { saveStrategyOffer } from "@ktrader/db/strategy-offers"
import { endSessions } from "@ktrader/db/sign-in-links"
import type { OperatorScope } from "@ktrader/db/tenancy"
import { withOperator } from "@ktrader/db/tenancy"
import { setAccountState } from "@ktrader/db/accounts"
import { createTenant } from "@ktrader/db/tenant-users"
import { openTestDatabase } from "@ktrader/db/testing/database"

import { createSharedOnly, SHARES_MS, SHARES_STALE_MS } from "./shared-only"
import { EXIT, runBot } from "./start"
import { runMemberBot } from "./member-process"
import { LIMITS, OWNER, ruleWith } from "./testing/bench"
import { processWith, sharedStore, START, WAITS } from "./testing/bot-process"

const ANNA: AccountViewer = {
  userId: "user-anna",
  role: "member",
  accountId: "tenant-anna",
}
const PAPER: BotOwner = { ...ANNA, side: "paper" }

/** What is shared with Anna, for a test to change while her bot runs. */
function sharing(...rules: Rule[]) {
  const [traded = WAITS] = rules
  const shared = { hashes: rules.map(bodyHash), isAway: false }
  const store = sharedStore()
  const started = processWith(
    {},
    {},
    {
      store,
      async runProcess(env, clients) {
        const sharedOnly = createSharedOnly({
          clock: clients.clock,
          log: () => undefined,
          read: () =>
            shared.isAway
              ? Promise.reject(new Error("No answer."))
              : Promise.resolve(shared.hashes),
        })
        await sharedOnly.start()
        return runBot(env, clients, undefined, {
          viewer: ANNA,
          sharedOnly,
          runs: OLD_BOTS.filter(({ id }) => id === "paper"),
        })
      },
    }
  )
  const arm = (owner: BotOwner) =>
    changeBotControl(store, owner, started.now(), () => ({
      enabled: true,
      mode: "paper",
      plan: { kind: "rule", rule: traded, counted: false, checksum: null },
      limits: LIMITS,
      armedTs: started.now(),
      armedUntil: started.now() + 3_600_000,
      flattenOnStop: false,
    }))
  const orders = async () =>
    openOrders((await readBotState(store, PAPER)).saved?.ledger ?? {})
  const held = async () => {
    const { saved } = await readBotState(store, PAPER)
    return saved ? openPositions(saved.account) : []
  }
  return { shared, store, started, arm, orders, held }
}

describe("the bot of a member", () => {
  it("trades on paper what is shared with them", async () => {
    const { started, arm, orders } = sharing(WAITS)
    await arm(PAPER)
    await started.run(10_000)
    expect(await orders()).toMatchObject([{ status: "resting" }])
  })

  it("opens nothing with a strategy that is not shared, also when it is armed", async () => {
    const { started, arm, orders } = sharing()
    await arm(PAPER)
    await started.run(10_000)
    expect(await orders()).toEqual([])
  })

  it("takes its open orders back and opens nothing new once sharing ends", async () => {
    const { shared, started, arm, orders } = sharing(WAITS)
    await arm(PAPER)
    await started.run(10_000)
    expect(await orders()).toHaveLength(1)
    shared.hashes = []
    await started.run(SHARES_MS + 5_000)
    expect(await orders()).toEqual([])
    await started.run(20_000)
    expect(await orders()).toEqual([])
  })

  it("sells what it holds by the strategy's own rule after sharing ended, and buys no more", async () => {
    const { shared, started, arm, held } = sharing(
      ruleWith({ exit: { target: 10 }, maxEntries: 9 })
    )
    await arm(PAPER)
    await started.run(10_000)
    expect(await held()).toHaveLength(1)
    shared.hashes = []
    await started.run(SHARES_MS + 5_000)
    expect(await held()).toHaveLength(1)
    Object.assign(started.shown, { bid: 7_000, ask: 7_200 })
    await started.run(10_000)
    expect(await held()).toEqual([])
    Object.assign(started.shown, { bid: 4_800, ask: 5_000 })
    await started.run(20_000)
    expect(await held()).toEqual([])
  })

  it("opens nothing when nobody can say for a minute what is shared", async () => {
    const { shared, started, arm, orders } = sharing(WAITS)
    await arm(PAPER)
    await started.run(5_000)
    shared.isAway = true
    await started.run(SHARES_STALE_MS + SHARES_MS + 5_000)
    expect(await orders()).toEqual([])
  })

  it("never touches the bots of the owner", async () => {
    const { started, store, arm } = sharing(WAITS)
    await arm(OWNER)
    const before = (await store.list("bot/owner/", null)).documents
    expect(before.length).toBeGreaterThan(0)
    await started.run(10_000)
    expect((await store.list("bot/owner/", null)).documents).toEqual(before)
    expect(await readBotStatus(store, OWNER)).toBeNull()
  })

  it("reads from the database what is shared, and has no key of the owner's", async () => {
    const database = await openTestDatabase()
    const { db } = database
    await ensureSchema(db)
    const asOperator = <T>(work: (scope: OperatorScope) => Promise<T>) =>
      withOperator({ operatorId: "owner" }, "test", work, db)
    const anna = await asOperator((scope) =>
      createTenant(
        scope,
        {
          ...{ accountId: ANNA.accountId, userId: ANNA.userId },
          ...{
            email: "anna@example.com",
            firstName: "Anna",
            lastName: "Example",
          },
        },
        START
      )
    )
    await asOperator((scope) =>
      saveStrategyOffer(
        scope,
        {
          ...{ versionId: "calm-river@1", name: "Calm river" },
          ...{ explanation: "Waits for a good price.", rule: WAITS },
          ...{ results: null, isForAll: false, users: [anna] },
        },
        START
      )
    )
    const store = sharedStore()
    const seen: string[][] = []
    const started = processWith(
      {
        ...{ MEMBER_ACCOUNT: ANNA.accountId, MEMBER_USER: ANNA.userId },
        ...{ DATABASE_URL: "postgres://stand-in" },
        KALSHI_TRADE_API_KEY_ID: "the owner's",
        KALSHI_TRADE_PRIVATE_KEY: "the owner's",
        BOT_JOURNAL_DIR: "/not/for/members",
      },
      { getDb: () => Promise.resolve(db) },
      {
        store,
        runProcess: (env, clients) =>
          runMemberBot(env, clients, (given, ...rest) => {
            seen.push(Object.keys(given))
            return runBot(given, ...rest)
          }),
      }
    )
    await vi.waitFor(() => {
      expect(seen).toHaveLength(1)
    })
    expect(seen[0]).toEqual(["MEMBER_ACCOUNT", "MEMBER_USER", "DATABASE_URL"])
    await changeBotControl(store, PAPER, started.now(), () => ({
      ...{ enabled: true, mode: "live", limits: LIMITS },
      plan: { kind: "rule", rule: WAITS, counted: false, checksum: null },
      ...{ armedTs: started.now(), armedUntil: started.now() + 3_600_000 },
    }))
    for (let turn = 0; turn < 40; turn++) {
      await started.run(500)
      // Postgres works outside the made-up time.
      await new Promise((done) => setTimeout(done, 10))
    }
    const { saved } = await readBotState(store, PAPER)
    expect(openOrders(saved?.ledger ?? {})).toEqual([])
    expect(await readBotStatus(store, PAPER)).not.toBeNull()
    started.signals.emit("SIGTERM")
    await started.run(5_000)
    await database.close()
  })

  it("goes on for a user who is signed out and switched off, and not for one whose account is closed", async () => {
    const database = await openTestDatabase()
    const { db } = database
    await ensureSchema(db)
    const asOperator = <T>(work: (scope: OperatorScope) => Promise<T>) =>
      withOperator({ operatorId: "owner" }, "test", work, db)
    const who = { accountId: ANNA.accountId, userId: ANNA.userId }
    const name = { firstName: "Anna", lastName: "Example" }
    const anna = await asOperator((scope) =>
      createTenant(scope, { ...who, ...name, email: "a@example.com" }, START)
    )
    await asOperator((scope) =>
      saveStrategyOffer(
        scope,
        {
          ...{ versionId: "calm-river@1", name: "Calm river" },
          ...{ explanation: "Waits for a good price.", rule: WAITS },
          ...{ results: null, isForAll: false, users: [anna] },
        },
        START
      )
    )
    const starts = async () => {
      const problems: (string | null | undefined)[] = []
      const started = processWith(
        {
          ...{ MEMBER_ACCOUNT: ANNA.accountId, MEMBER_USER: ANNA.userId },
          DATABASE_URL: "postgres://stand-in",
        },
        { getDb: () => Promise.resolve(db) },
        {
          runProcess: (env, clients) =>
            runMemberBot(env, clients, (_env, { clock }, _work, place) => {
              problems.push(place?.sharedOnly.problem(WAITS, clock.now()))
              return Promise.resolve(0)
            }),
        }
      )
      return { code: await started.ended, problems }
    }
    // What the super user does on the page of users with "Let their bots go on".
    await asOperator(async (scope) => {
      await setAccountState(scope, ANNA.accountId, "suspended")
      await endSessions(scope, who, START + 86_400_000)
    })
    expect(await starts()).toEqual({ code: 0, problems: [null] })
    await asOperator((scope) =>
      setAccountState(scope, ANNA.accountId, "closed")
    )
    expect(await starts()).toEqual({ code: EXIT.wrongSettings, problems: [] })
    await database.close()
  })

  it("does not start without a user and a database", async () => {
    for (const env of [{}, { MEMBER_ACCOUNT: "a", MEMBER_USER: "b" }]) {
      const started = processWith(env, {}, { runProcess: runMemberBot })
      expect(await started.ended).toBe(EXIT.wrongSettings)
      expect(started.events()).toEqual(["bot_not_started"])
    }
  })
})
