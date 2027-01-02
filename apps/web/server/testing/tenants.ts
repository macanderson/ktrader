/**
 * Three tenants that each have something of every kind, for tests of the boundary between
 * them: the owner, and two members with invented names. What belongs to one carries its
 * `mark`, in every id that has room for it and in every text, so that an answer to somebody
 * else that holds one has leaked.
 */
import { ask } from "@ktrader/capabilities/approval"
import { BOT_REACTION, defaultPlan } from "@ktrader/core"
import {
  changeBotControl,
  changeBotList,
  type Db,
  type DocumentStore,
  memoryStore,
  saveOwnTrade,
  tenantStorage,
  type Viewer,
  writeBotStatus,
} from "@ktrader/db"
import { activityOf } from "@ktrader/db/bot-activity"
import { ownerOfBot } from "@ktrader/db/bot-owner"
import { setOnlyConnection } from "@ktrader/db/connections"
import { registerExperiment } from "@ktrader/db/experiments"
import {
  recordTrial,
  saveBotHistory,
  saveRule,
  saveSetting,
} from "@ktrader/db/personal"
import { registerStrategy } from "@ktrader/db/strategies"
import { withAccount, withOperator } from "@ktrader/db/tenancy"
import { tenantOf } from "@ktrader/db/tenant"
import { createTenant } from "@ktrader/db/tenant-users"
import {
  experimentWish,
  fill,
  order,
  run,
  strategyWish,
  trial,
} from "@ktrader/db/testing/samples"

import { recordEnd, recordStart } from "../../lib/backtest/server/record"
import { type Answer, chatsOf } from "../agent/chats"
import { saveVersion } from "../artifacts/store"
import { saveAnswer } from "../capabilities/backtest-answers"
import { changeApprovals } from "../capabilities/store"
import { saveWake } from "../shepherd/store"

import { botStatus, NOW } from "./tools"

export interface Person {
  viewer: Viewer
  /** In everything that is theirs, and in nothing else. */
  mark: string
  /** An id of `isBotId`: a bot with real money that is on the list of this person alone. */
  bot: string
}

export const THE_OWNER: Person = {
  viewer: { userId: "owner", role: "owner" },
  mark: "zzowner",
  bot: "bowner",
}
const member = (mark: string, bot: string): Person => ({
  viewer: {
    accountId: `tenant-${mark}`,
    userId: `user-${mark}`,
    role: "member",
  },
  mark,
  bot,
})
export const ANNA = member("zzanna", "banna1")
export const BERT = member("zzbert", "bbert1")
export const PEOPLE = [THE_OWNER, ANNA, BERT] as const
/** Ids of the same shape as everybody's, which nobody has. */
export const NOBODY = member("zznemo", "bnemo1")

/** The dataset of everybody's backtest. */
export const DATASET = "sample-dataset"

/** What of theirs can be asked for by its id. */
export const idsOf = ({ mark, bot }: Person) => ({
  bot,
  /** On paper, of the first bot. */
  run: `run-${mark}`,
  /** Of the bot on the list: its id is in there, as `botOfRun` reads it. */
  realRun: `run-${mark}-${bot}`,
  rule: `rule-${mark}`,
  trial: `trial-${mark}`,
  change: `change-${mark}`,
  /** A conversation with the agent, and its one message, which is answered. */
  chat: `chat-${mark}`,
  turn: `turn-${mark}`,
  /** A report in the library, with two versions. */
  artifact: `report-${mark}`,
})
export type Ids = ReturnType<typeof idsOf>

/** Their report in the library. Also for a test that runs after the ones that delete it. */
export async function fillLibrary(
  store: DocumentStore,
  { viewer, mark, bot }: Person
): Promise<void> {
  const ids = idsOf({ viewer, mark, bot })
  for (const number of [1, 2])
    await saveVersion(
      { store, viewer },
      {
        ...{ id: ids.artifact, conversation: ids.chat },
        after: number === 1 ? null : 1,
        begins: `Wrote ${mark}`,
        artifact: {
          ...{ title: `Report ${mark}`, kind: "performance", period: null },
          ...{ account: mark, cover: null, madeTs: NOW + number },
          blocks: [{ id: "b1", type: "text", text: `Wrote ${mark} ${number}` }],
        },
      }
    )
}

/** Everything of a person that `read` of the tests can come across. */
async function fillDocuments(
  store: DocumentStore,
  { viewer, mark, bot }: Person
): Promise<void> {
  const ids = idsOf({ viewer, mark, bot })
  const plan = defaultPlan()
  await changeBotList(store, viewer, (bots) => [
    ...bots,
    {
      ...{ id: bot, name: `Bot ${mark}`, side: "real", series: "KXBTC15M" },
      ...{ share: null, version: null, createdTs: NOW, archivedTs: null },
    } as const,
  ])
  const bots = [
    { ...viewer, side: "paper" },
    { ...viewer, side: "real" },
    ownerOfBot(viewer, { id: bot, side: "real" }),
  ] as const
  for (const owner of bots) {
    await writeBotStatus(store, owner, {
      ...botStatus(owner.side === "paper" ? "paper" : "live"),
      ...{ runId: ids.run, note: `Note ${mark}`, problem: `Problem ${mark}` },
    })
    await activityOf(owner).save(store, {
      lines: [
        {
          ...{ id: `line-${mark}`, ts: NOW, level: "info", kind: "bot" },
          ...{ ticker: null, text: `Did ${mark}` },
        } as const,
      ],
    })
    await saveOwnTrade(store, owner, {
      ...{ ticker: `KXBTC15M-${mark}`, side: "yes", price: 4_000, ts: NOW },
    } as const)
    await changeBotControl(store, owner, NOW, () => ({ enabled: false }))
  }
  await changeApprovals(store, viewer, (before) =>
    ask(before, {
      ...{ id: ids.change, capability: "bot_start", input: { bot: "real" } },
      ...{
        summary: `Start ${mark}`,
        details: [{ label: "For", value: mark }],
        via: "app",
      },
      ...{ conversation: `talk-${mark}`, askedTs: NOW },
    })
  )
  const chats = chatsOf(store, viewer)
  const key = { chat: ids.chat, turn: ids.turn }
  await chats.begin(
    {
      ...{ conversation: ids.chat, id: ids.turn, message: `Asked ${mark}` },
      history: [{ role: "user", text: `Told ${mark}` }],
    },
    NOW
  )
  const answer = {
    ...chats.emptyAnswer(NOW),
    state: "done",
    events: [
      { type: "text", text: `Said ${mark}` },
      { type: "end", ok: true, text: "", costUsd: 0, models: [] },
    ],
  } satisfies Answer
  await chats.replaceAnswer(key, answer, null)
  await chats.over(key, answer)
  await fillLibrary(store, { viewer, mark, bot })
  const started = {
    ...{ id: ids.trial, ts: NOW, datasetVersion: mark, ruleHash: mark },
    ...{ rule: plan.rule, reaction: BOT_REACTION },
    ...{ locked: false, from: NOW - 1, to: NOW, end: null },
  } as const
  await recordStart(store, viewer, DATASET, started)
  await recordEnd(store, viewer, DATASET, ids.trial, {
    ...{ kind: "problem", ts: NOW, problem: `Broke ${mark}` },
  })
  await saveAnswer(store, viewer, {
    ...{ run: ids.trial, datasetId: DATASET, tried: 1, startedTs: NOW },
    ...{ cutOffTs: NOW, isChecking: false },
    answer: { ok: true, value: { said: `Answer ${mark}` } },
  })
}

async function fillRows(db: Db, { viewer, mark, bot }: Person): Promise<void> {
  const ids = idsOf({ viewer, mark, bot })
  await saveSetting(db, viewer, "name", mark, NOW)
  const name = `Rule ${mark}`
  const rule = { ...defaultPlan().rule }
  await saveRule(db, viewer, { id: ids.rule, name, rule }, NOW)
  await recordTrial(db, viewer, trial({ id: ids.trial }))
  for (const [mode, runId] of [
    ["paper", ids.run],
    ["live", ids.realRun],
  ] as const) {
    const clientId = `${runId}-0001`
    await saveBotHistory(db, viewer, {
      run: run({ id: runId, mode }),
      orders: [
        order({
          ...{ clientId, reason: `Bought ${mark}` },
          ...{ ticker: `KXBTC15M-${mark}`, status: "filled" },
        }),
      ],
      fills: [
        fill({
          ...{ id: `fill-${runId}`, clientId, orderId: `exchange-${runId}` },
          ticker: `KXBTC15M-${mark}`,
        }),
      ],
      equity: [{ ts: NOW, pnl: 1 }],
    })
  }
}

/** What only the super user has: research, strategies and the reports of Shepherd. */
async function fillSystem(db: Db, store: DocumentStore): Promise<void> {
  const { viewer, mark } = THE_OWNER
  await registerExperiment(
    db,
    viewer,
    experimentWish({ id: `test-${mark}`, title: `Test ${mark}` }),
    NOW
  )
  await registerStrategy(
    db,
    viewer,
    strategyWish({ id: `strategy-${mark}`, name: `Strategy ${mark}` }),
    NOW
  )
  await saveWake(store, viewer, {
    ...{ id: `wake-${mark}`, startedTs: NOW, endedTs: NOW, tries: 1 },
    why: { day: "2026-12-28", alarms: [] },
    ...{ brief: [], asked: [], report: `Report ${mark}`, problem: null },
    ...{ costUsd: 0, countedUsd: 0, models: [] },
  })
}

/** Makes the members, and gives everybody what is theirs through their own sight of the stores. */
export async function fillTenants(db: Db, store: DocumentStore): Promise<void> {
  for (const person of PEOPLE) {
    const { viewer, mark } = person
    const { accountId, userId } = viewer
    if (accountId !== undefined)
      await withOperator(
        { operatorId: "tester" },
        "test",
        (scope) =>
          createTenant(
            scope,
            {
              ...{ accountId, userId, email: `${mark}@example.com` },
              ...{ firstName: `First ${mark}`, lastName: `Last ${mark}` },
            },
            NOW
          ),
        db
      )
    const own = tenantStorage(viewer, {
      store,
      openDb: () => Promise.resolve(db),
    })
    await fillDocuments(own.store, person)
    const ownDb = await own.openDb()
    if (ownDb) await fillRows(ownDb, person)
    await withAccount(
      { ...viewer, accountId: tenantOf(viewer) },
      (scope) =>
        setOnlyConnection(scope, "kalshi", {
          ...{ id: `connection-${mark}`, exchange: "kalshi", keyName: mark },
          ...{ scopes: ["read"], subaccount: null, checkedTs: NOW },
          ...{ keyType: "ed25519", keyHint: mark, addedTs: NOW },
          encryptedKey: `sealed-${mark}`,
        }),
      db
    )
  }
  await fillSystem(db, store)
}

export interface WatchedStore {
  store: DocumentStore
  /** The names, or the beginnings of names, that were asked for since the last `forget`. */
  touched: Set<string>
  /** Every document as text, by its name. */
  everything(): Promise<Record<string, string>>
}

/** A store in this process that remembers what was asked for. */
export function watchedStore(): WatchedStore {
  const inner = { ...memoryStore(), kind: "blob" } as const
  const touched = new Set<string>()
  const noted = (...names: string[]): void => {
    for (const name of names) touched.add(name)
  }
  return {
    touched,
    store: {
      kind: inner.kind,
      read: (name) => (noted(name), inner.read(name)),
      write: (name, body) => (noted(name), inner.write(name, body)),
      compareAndSwap: (name, body, expected) => (
        noted(name),
        inner.compareAndSwap(name, body, expected)
      ),
      list: (prefix, next) => (noted(prefix), inner.list(prefix, next)),
      remove: (names) => (noted(...names), inner.remove(names)),
    },
    async everything() {
      const all: Record<string, string> = {}
      let next: string | null = null
      do {
        const page = await inner.list("", next)
        for (const { name } of page.documents) {
          const saved = await inner.read(name)
          all[name] = new TextDecoder().decode(saved?.body)
        }
        next = page.next
      } while (next !== null)
      return all
    },
  }
}
