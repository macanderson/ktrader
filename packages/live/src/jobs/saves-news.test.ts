import type { BotStatus, BotStatusDetails } from "@ktrader/core"
import { DEFAULT_LIMITS, SIGNAL_GENESIS } from "@ktrader/core"
import { addBot, putAway } from "@ktrader/core/bots/list"
import type { ListedBot } from "@ktrader/core/bots/list"
import { count, noCounts, turnReport } from "@ktrader/core/records/turn-counts"
import type { CountKey } from "@ktrader/core/records/turn-counts"
import {
  changeBotList,
  memoryStore,
  ownerOfBot,
  writeBotStatus,
} from "@ktrader/db"
import { beforeEach, expect, it } from "vitest"

import { readSavesNews } from "./saves-news"

const VIEWER = { userId: "owner", role: "owner" } as const
/** Noon in New York. */
const NOON = Date.UTC(2027, 0, 5, 17)
const HOUR = 60 * 60_000

let store: ReturnType<typeof memoryStore>
beforeEach(() => {
  store = memoryStore()
})

const says = (
  bot: Pick<ListedBot, "id" | "side">,
  ts: number,
  ...keys: CountKey[]
): Promise<void> => {
  const at = { openTs: ts, closeTs: ts + 15 * 60_000 }
  const status: BotStatus & BotStatusDetails = {
    ...{ runId: "r", heartbeatTs: ts, revision: 1, state: "running" },
    ...{ mode: "paper", stopReason: null, note: "", problem: null },
    ...{ limits: DEFAULT_LIMITS, cash: 1, atRisk: 0, drawdown: 0 },
    ...{ pnlToday: 0, pnlTotal: 0, feesTotal: 0, armedUntil: null },
    ...{ rule: null, openOrders: [], positions: [] },
    shift: { holder: "h", startedTs: ts, endsTs: null, leaseUntil: ts },
    signals: { seq: 0, hash: SIGNAL_GENESIS },
    counts: turnReport(count(noCounts(ts), ts, at, ...keys), ts),
  }
  return writeBotStatus(store, ownerOfBot(VIEWER, bot), status)
}

const REAL = { id: "real", side: "real" } as const
const PAPER = { id: "paper", side: "paper" } as const

it("names a bot once a day, by an id that stays, and no number", async () => {
  await says(REAL, NOON, "ordered", "too_late", "lost_to_saves")
  await says(PAPER, NOON, "ordered", "too_late")
  const first = await readSavesNews(store, VIEWER, NOON + 60_000)
  expect(first).toMatchObject([
    {
      id: "saves-real-2027-01-05",
      title:
        "the bot with real money loses orders because saving takes too long",
    },
  ])
  await says(REAL, NOON + HOUR, "lost_to_saves", "lost_to_saves")
  const [later] = await readSavesNews(store, VIEWER, NOON + HOUR)
  expect(later).toMatchObject({ id: first[0]?.id, text: first[0]?.text })
  await says(REAL, NOON + 24 * HOUR, "lost_to_saves")
  expect(await readSavesNews(store, VIEWER, NOON + 24 * HOUR)).toMatchObject([
    { id: "saves-real-2027-01-06" },
  ])
})

it("has nothing to say of a bot that is silent for a day, that says nothing or that is not there", async () => {
  expect(await readSavesNews(store, VIEWER, NOON)).toEqual([])
  await says(PAPER, NOON, "bought", "ordered", "filled")
  expect(await readSavesNews(store, VIEWER, NOON)).toEqual([])
  await says(PAPER, NOON, "lost_to_saves")
  expect(await readSavesNews(store, VIEWER, NOON + HOUR)).toHaveLength(1)
  expect(await readSavesNews(store, VIEWER, NOON + 24 * HOUR)).toEqual([])
})

it("calls a bot of the list by its name, and leaves out the one that was put away and those that try out strategies", async () => {
  const made = { series: "KXETH15M", version: null, createdTs: NOON }
  const ids = ["b00001", "b00002", "b00003"] as const
  await changeBotList(store, VIEWER, (bots) =>
    putAway(
      addBot(
        addBot(
          addBot(bots, {
            ...{ ...made, id: ids[0], name: "Ether", side: "real" },
            share: 4_000,
          }),
          {
            ...{ ...made, id: ids[1], name: "Old", side: "real" },
            share: 1_000,
          }
        ),
        { ...made, id: ids[2], name: "A try", side: "paper", share: null }
      ),
      ids[1],
      NOON
    )
  )
  for (const [id, side] of [
    [ids[0], "real"],
    [ids[1], "real"],
    [ids[2], "paper"],
  ] as const)
    await says({ id, side }, NOON, "lost_to_saves")
  const news = await readSavesNews(store, VIEWER, NOON)
  expect(news.map(({ title }) => title)).toEqual([
    'the bot "Ether" loses orders because saving takes too long',
  ])
})
