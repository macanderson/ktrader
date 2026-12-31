/** Made-up signs of the watch for the scene "trading": one in doubt, one that rang, and more than the page shows at once. */
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { oddsEvidence } from "@ktrader/core/watch/evidence"
import { addRound, startResultSign } from "@ktrader/core/watch/result-sign"
import type {
  ResultSign,
  ResultSignName,
} from "@ktrader/core/watch/result-sign"
import type { BotOwner, DocumentStore } from "@ktrader/db"
import { gapSignsDocument, LINES_KEPT } from "@ktrader/live/gap-signs"
import {
  NO_RESULT_SIGNS,
  resultSignDocuments,
  streamKey,
} from "@ktrader/live/result-signs"
import type { SavedResultStream } from "@ktrader/live/result-signs"
import { planOf, signAfter, steady } from "@ktrader/live/testing/gap-days"

import { BOT_SAMPLE_NOW } from "./bot-desk-folder"

const ROUND = 900_000
const SERIES = ["KXETH15M", "KXSOL15M", "KXXRP15M", "KXDOGE15M"]

/** A sign after `rounds` rounds of which the last `lost` went against our odds. */
function signOf(rounds: number, lost: number): ResultSign {
  let sign = startResultSign()
  for (let left = rounds; left > 0; left--) {
    const evidence = oddsEvidence(0.9, 0.8, left > lost)
    const ts = BOT_SAMPLE_NOW - left * ROUND
    sign = addRound(sign, ts, evidence, 1e9)?.sign ?? sign
  }
  return sign
}

export async function writeWatch(
  store: DocumentStore,
  { side = "paper" }: BotOwner
): Promise<void> {
  await gapSignsDocument.save(store, {
    signs: {
      "eth-15m": signAfter(planOf("eth-15m"), steady(20)),
      "sol-15m": signAfter(planOf("sol-15m", 40), steady(12)),
    },
  })
  const streams = SERIES.map((series, at): SavedResultStream => ({
    side,
    series,
    hash: String(at).repeat(64),
    version: STRATEGY_VERSIONS[at]?.id ?? null,
    has: true,
    seenTs: BOT_SAMPLE_NOW - ROUND,
    state: {
      ...signOf(40 + at, at * 6),
      alarms: at === 0 ? 1 : 0,
      refused: at,
    },
    // More than a day of them, so that the page can tell the wait in days.
    rounds: Array.from({ length: LINES_KEPT }, (_, back) => ({
      ts: BOT_SAMPLE_NOW - (LINES_KEPT - back) * ROUND,
      share: 0,
      counted: true,
      measure: [0.9, 0.8] as [number, number],
    })),
    rang: at === 0 ? [BOT_SAMPLE_NOW - 96 * ROUND] : [],
    doubted: [],
    runs: ["sample"],
  }))
  const save = (sign: ResultSignName) =>
    resultSignDocuments[sign].save(store, {
      ...NO_RESULT_SIGNS,
      streams: Object.fromEntries(streams.map((one) => [streamKey(one), one])),
    })
  await save("results")
  await save("odds")
}
