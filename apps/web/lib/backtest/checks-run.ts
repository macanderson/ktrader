/**
 * The checks of a finished run, as its worker works them out: after the result,
 * on the same days, so no number of the result waits for them.
 */
import type { BacktestInput } from "@ktrader/core/sim/backtest"
import { runChecks } from "@ktrader/core/sim/robust"
import type { Checks } from "@ktrader/core/sim/robust"

import type { FromWorker } from "./messages"

/**
 * Works out how far the result of a run can be trusted, and posts it. Never
 * rejects: when the checks cannot be worked out, the page hears that instead,
 * and the result stands without them.
 */
export async function postChecks(
  runId: string,
  input: BacktestInput,
  post: (message: FromWorker) => void
): Promise<void> {
  // One turn first. A page that runs this on its own thread, as the practice
  // does, then gets to show the result before the checks keep it busy.
  await new Promise((resolve) => setTimeout(resolve))
  let checks: Checks | null = null
  try {
    checks = runChecks(input)
  } catch {
    // Nothing to add: null says that they are missing.
  }
  post({ type: "checks", runId, checks })
}
