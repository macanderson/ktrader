import type { Viewer } from "@ktrader/db"
import { FAVORITES } from "@ktrader/core/rules/favorites"
import { bodyHash, versionOf } from "@ktrader/core/strategy/catalog"
import { startResultSign } from "@ktrader/core/watch/result-sign"
import { blobLike } from "@ktrader/live/jobs/testing/market"
import { resultSignDocuments, streamKey } from "@ktrader/live/result-signs"
import type { SavedResultStream } from "@ktrader/live/result-signs"
import { strategyWords } from "@ktrader/live/watch-state"
import { afterEach, expect, it, vi } from "vitest"

import type { BotOwner } from "./side"
import { readBotWatch } from "./watch-signs"

const OWNER: Viewer = { userId: "owner", role: "owner" }
const DAY = 86_400_000
const NOW = Date.UTC(2027, 1, 20, 12)

const stream = (changes: Partial<SavedResultStream>): SavedResultStream => ({
  side: "paper",
  series: "KXETH15M",
  hash: bodyHash(FAVORITES),
  version: versionOf(FAVORITES)?.id ?? null,
  has: true,
  state: { ...startResultSign(), lastTs: NOW - DAY, counted: 7, refused: 1 },
  rounds: [],
  rang: [NOW - 40 * DAY, NOW - 2 * DAY],
  doubted: [],
  runs: ["run-1"],
  ...changes,
})
const save = (
  store: ReturnType<typeof blobLike>,
  sign: "results" | "odds",
  ...streams: SavedResultStream[]
) =>
  resultSignDocuments[sign].save(store, {
    read: {},
    streams: Object.fromEntries(streams.map((one) => [streamKey(one), one])),
  })
const read = (
  store: ReturnType<typeof blobLike>,
  side: BotOwner["side"] = "paper"
) => readBotWatch({ store, viewer: { ...OWNER, side }, now: () => NOW })

afterEach(() => void vi.restoreAllMocks())

it("shows both signs of what this bot traded in the last month, and names what waits", async () => {
  const store = blobLike()
  const old = { ...startResultSign(), lastTs: NOW - 31 * DAY }
  const never = { state: startResultSign(), rang: [] }
  await save(
    store,
    "results",
    stream({}),
    stream({ series: "KXSOL15M", state: old }),
    stream({ series: "KXBTC15M", ...never }),
    stream({ series: "KXXRP15M", side: "real" })
  )
  await save(store, "odds", stream({ has: false, ...never }))
  const paper = await read(store)
  expect(paper).toMatchObject({
    falseAlarmsAYear: 1,
    dividedAmong: 4,
    waits: ["Bitcoin's 15-minute windows"],
    problems: [],
  })
  expect(paper?.strategies).toEqual([
    {
      key: streamKey(stream({})),
      strategy: strategyWords(versionOf(FAVORITES)?.id ?? null),
      contracts: "Ethereum's 15-minute windows",
      results: {
        stage: "watching",
        wayToAlarm: 0,
        inDoubt: false,
        rangAt: NOW - 2 * DAY,
        read: 7,
        refused: 1,
      },
      odds: {
        stage: "cannot",
        wayToAlarm: 0,
        inDoubt: false,
        rangAt: null,
        read: 0,
        refused: 0,
      },
      roundsToSee: null,
    },
  ])
  expect(
    paper?.gaps.map(({ contracts, sign }) => [contracts, sign.stage])
  ).toEqual([
    ["Bitcoin's 15-minute windows", "waits"],
    ["Ethereum's 15-minute windows", "learning"],
    ["Solana's 15-minute windows", "learning"],
    ["XRP's 15-minute windows", "learning"],
  ])
  const real = await read(store, "real")
  expect(real?.strategies.map(({ contracts }) => contracts)).toEqual([
    "XRP's 15-minute windows",
  ])
})

it("keeps the page when the signs cannot be read", async () => {
  vi.spyOn(console, "error").mockReturnValue(undefined)
  const store = blobLike()
  store.read = () => Promise.reject(new Error("away"))
  expect(await read(store)).toBeNull()
})
