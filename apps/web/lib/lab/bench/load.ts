/** What the bench of the Lab shows: what `bench_read` answers, with every leg. */
import type { BotTools } from "@/app/api/bot/service"
import type { BotSide } from "@/app/bot/side"
import {
  type StrategyBench,
  strategyBenchOf,
} from "@/server/capabilities/bench"
import { logError } from "@/server/log"

import type { Told } from "../experiments/load"

/** As many as `bench_read` gives at once. The page filters them by itself. */
const MOST = 500

export async function readLabBench(
  bots: Record<BotSide, BotTools>
): Promise<Told<StrategyBench>> {
  try {
    return {
      ok: true,
      value: await strategyBenchOf(bots, {
        ...{ state: null, series: null },
        most: MOST,
      }),
    }
  } catch (error) {
    logError("reading the bench of strategies", error)
    return {
      ok: false,
      problem:
        "The storage did not answer, so the bench is missing. Load the page again in a minute.",
    }
  }
}
