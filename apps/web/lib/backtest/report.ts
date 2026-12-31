/** What a run with a result reports. One function, because the page and the server both make runs, and their records must not differ. */
import type { BacktestResult } from "@ktrader/core"
import { runMoneyOf } from "@ktrader/core/account"
import { SCORING } from "@ktrader/core/sim/scoring"

import type { EndReport } from "./api"

export const reportOf = ({
  all,
  verdict,
  account,
}: Pick<BacktestResult, "all" | "verdict" | "account">): EndReport => ({
  kind: "result",
  stats: all,
  verdict,
  scoring: SCORING,
  ...(account && { account: runMoneyOf(account) }),
})
