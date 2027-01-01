/**
 * Reads what the nightly tests made of our setups, for the Strategies
 * page and for the agent's `bot_status`. The page reads it once, with itself: the setups
 * then stand in their order from the start, and no button moves under a finger.
 */
import { readSetScores, type SetScore } from "@ktrader/live/scores"

import { logError } from "../../server/log"
import type { BotTools } from "../api/bot/service"
import type { SetupTest, SetupTests } from "./api"

function testOfScore(score: SetScore): SetupTest {
  if ("problem" in score) return { problem: score.problem }
  const { days, from, through, joined, account } = score
  return { days, from, through, ...(joined && { joined }), account }
}

/** Null when the tests could not be read. A setup that no night has tested has no entry. */
export async function readSetupTests({
  store,
  viewer,
  caller,
}: Pick<BotTools, "store" | "viewer" | "caller">): Promise<SetupTests | null> {
  try {
    const record = await readSetScores(store, viewer, caller)
    return Object.fromEntries(
      Object.entries(record?.sets ?? {}).map(([key, score]) => [
        key,
        testOfScore(score),
      ])
    )
  } catch (error) {
    logError("reading the nightly tests of our setups", error)
    return null
  }
}
