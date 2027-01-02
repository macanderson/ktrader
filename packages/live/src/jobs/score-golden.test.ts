/**
 * Holds `SCORING` (`../scores.ts`) to its word: while it stays the same, the same days
 * give the same results, to the last cent. The job tests the whole catalog and sets of it
 * on five weeks of made-up days, and `testing/scores-<SCORING>.txt` says what it wrote.
 * `scores-<SCORING>-books.txt` is the same with looks at thin order books, which cut many orders.
 *
 * When this fails, the replay, the account, the odds or the scores give other results than
 * before. If that was not meant, undo it. If it was, raise `SCORING`, so that the job tests
 * every strategy again, and `SET_SCORING` for the sets: when only their
 * lines differ, that one alone. Then write the new files, in `packages/live`:
 *
 *     npx vitest run src/jobs/score-golden.test.ts -u
 *
 * A new strategy or a new set only adds lines. It needs `-u` alone.
 */
import { createHash } from "node:crypto"

import type { MarketBars } from "@ktrader/core"
import type { RunMoney } from "@ktrader/core/account"
import type { PlanMarket } from "@ktrader/core/plan-legs"
import { findVersion, STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { withWindowStrikes } from "@ktrader/core/sim/ladder-hour"
import { SCORING } from "@ktrader/core/sim/scoring"
import { bitcoinDays } from "@ktrader/core/testing/bitcoin-days"
import { CONTRACT, DOLLAR } from "@ktrader/core/units"
import type { DocumentStore } from "@ktrader/db"
import { expect, it } from "vitest"

import {
  readScores,
  readSetScores,
  type SetScore,
  type StrategyScore,
} from "../scores"
import { lookAt, writeLines } from "../testing/looks"
import { keyOfSet, SCORED_SETS, type ScoredSet } from "./score-sets"
import {
  runScoreStrategies,
  type ScoredDataset,
  type ScoreStrategiesRequest,
} from "./score-strategies"
import { blobLike } from "./testing/market"
import {
  BEGIN,
  BTC,
  clockAt,
  ETH,
  HOURLY,
  NOW,
  OWNER,
  publish,
  SECOND,
} from "./testing/scores"

/**
 * Each test computes for half a minute, and for more than one on a busy machine of CI, whose
 * limit for a test is 60 seconds. It fails by what it finds and not by how fast the machine is.
 */
const MAX_MS = 300_000

/** Enough for K scores of a strategy that first learns for two weeks. */
const DAYS = 36
/** The coins of the sets, each with a seed of its own. */
const COINS: readonly ScoredDataset[] = [
  BTC,
  ETH,
  { id: "sol-15m", series: "KXSOL15M" },
  { id: "xrp-15m", series: "KXXRP15M" },
]

const setOf = (...parts: [id: string, market: PlanMarket][]): ScoredSet => ({
  name: parts
    .map(([id, { series, share }]) => `${id} ${series} ${share}`)
    .join(" + "),
  parts: parts.map(([id, market]) => {
    const version = findVersion(id)
    if (!version) throw new Error(`The catalog has no ${id}.`)
    return { hash: version.hash, rule: version.rule, market }
  }),
})
const SETS: readonly ScoredSet[] = [
  ...SCORED_SETS,
  // Strategies on one contract share what they hold there, on windows and on levels.
  setOf(
    ["learned-odds@10", { series: BTC.series, share: 1 }],
    ["learned-odds@7", { series: BTC.series, share: 0.5 }]
  ),
  setOf(
    ["hourly-learned-odds@1", { series: HOURLY.series, share: 1 }],
    ["patient-favorite@1", { series: HOURLY.series, share: 0.5, grows: true }],
    ["above-98@1", { series: BTC.series, share: 0.5 }]
  ),
  // The window that closes with an hour and the levels of that hour: two stakes, one cash.
  setOf(
    ["above-98@1", { series: BTC.series, share: 1 }],
    ["ladder-above-98@1", { series: HOURLY.series, share: 1 }]
  ),
]

async function publishDays(store: DocumentStore): Promise<void> {
  for (const [at, coin] of COINS.entries()) {
    const days = bitcoinDays({
      seed: at + 1,
      days: DAYS,
      firstDay: BEGIN,
      ...(coin !== BTC && { levels: 0 }),
    })
    const windows = days.map((day) =>
      day.windows.map((market): MarketBars => ({
        ...market,
        ticker: `${coin.series}-${market.ticker}`,
      }))
    )
    await publish(store, coin, windows)
    if (coin === BTC)
      await publish(
        store,
        HOURLY,
        // As the history job saves them: a ladder rule goes by these strikes.
        days.map((day) => withWindowStrikes(day.hourly, day.windows))
      )
  }
}

/** Twelve digits hold every cent, and leave out the last bits in which two processors may differ. */
const digest = (made: object): string =>
  createHash("sha256")
    .update(
      JSON.stringify(made, (_, value: unknown) =>
        typeof value === "number" ? Number(value.toPrecision(12)) : value
      )
    )
    .digest("hex")
    .slice(0, 12)

const dollars = (micros: number): string => (micros / DOLLAR).toFixed(2)
const moneyWords = (account: RunMoney | undefined): string =>
  account
    ? `account ${dollars(account.start)} to ${dollars(account.end)}, K ${account.kScores?.profit ?? "-"}/${account.kScores?.safety ?? "-"}`
    : "no account"

/** What a line says, without what depends on when the test ran. */
function wordsOf(line: StrategyScore | SetScore): string {
  const { testedTs: _ts, scoring: _scoring, ...rest } = line
  const {
    version: _one,
    versions: _all,
    ...made
  } = {
    version: null,
    versions: null,
    ...rest,
  }
  if ("problem" in line) return line.problem
  const trades =
    "stats" in line
      ? `${line.stats.trades} trades, ${dollars(line.stats.pnl)} made, `
      : ""
  return `${line.days} days, ${trades}${moneyWords(line.account)}, ${digest(made)}`
}

/** Looks at the books of every series, with 2 to 41 contracts on offer. */
const writeBooks = (store: DocumentStore): Promise<void> =>
  writeLines(
    store,
    { ...OWNER, side: "paper" },
    [...COINS, HOURLY].flatMap(({ series }) =>
      Array.from({ length: 120 }, (_, n) =>
        lookAt("run-1", n, (2 + ((n * 37) % 40)) * CONTRACT, {
          ticker: `${series}-${n}`,
        })
      )
    )
  )

/** What the job writes, a line for each strategy on each dataset, and for each set. */
async function wordsIn(store: DocumentStore): Promise<string> {
  await publishDays(store)
  const run = (
    what: Pick<ScoreStrategiesRequest, "catalog" | "datasets" | "sets">
  ) =>
    runScoreStrategies({
      ...what,
      store,
      clock: clockAt(NOW),
      viewer: OWNER,
      openDb: () => Promise.resolve(null),
      deadline: NOW + 800 * SECOND,
    })
  const lines: string[] = []

  await run({ datasets: [BTC, HOURLY], sets: [] })
  for (const { id: dataset } of [BTC, HOURLY]) {
    const { strategies = {} } =
      (await readScores(store, OWNER, dataset, "person")) ?? {}
    for (const { id, hash } of STRATEGY_VERSIONS) {
      const line = strategies[hash]
      if (line) lines.push(`${id} on ${dataset}: ${wordsOf(line)}`)
    }
  }

  await run({ datasets: [...COINS, HOURLY], sets: SETS, catalog: [] })
  const { sets = {} } = (await readSetScores(store, OWNER, "person")) ?? {}
  for (const set of SETS) {
    const line = sets[keyOfSet(set)]
    if (line) lines.push(`${set.name}: ${wordsOf(line)}`)
  }
  return `${lines.join("\n")}\n`
}

it(
  "gives the same days the same results as before while SCORING is the same",
  async () => {
    await expect(await wordsIn(blobLike())).toMatchFileSnapshot(
      `./testing/scores-${SCORING}.txt`
    )
  },
  MAX_MS
)

it(
  "does the same where order books offer too little",
  async () => {
    const store = blobLike()
    await writeBooks(store)
    await expect(await wordsIn(store)).toMatchFileSnapshot(
      `./testing/scores-${SCORING}-books.txt`
    )
  },
  MAX_MS
)
