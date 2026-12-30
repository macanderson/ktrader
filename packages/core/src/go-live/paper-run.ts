/**
 * The paper run: one frozen rule and one paper account. It has no end of its own.
 * `paper-record.ts` judges it after set numbers of orders, and it goes on after
 * every verdict, also after a deep fall (the owner's decision of 29 December 2026).
 *
 * It says nothing about real money: that has checks of its own.
 */
import type { BotControl, BotPlan } from "../bot"
import { DEFAULT_MONEY, PAPER_LIMITS } from "../money"
import type { BotMoney } from "../money"
import type { RiskLimits } from "../orders"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { DOLLAR } from "../units"

export const PAPER_RUN = {
  /** In every order. */
  contracts: 100,
  /** What the paper account starts with. */
  bankroll: 10_000 * DOLLAR,
} as const

const rule: Rule = {
  ...EVERY_MINUTE,
  size: { kind: "contracts", contracts: PAPER_RUN.contracts },
}

/**
 * The frozen plan. The checksum is written down here and not worked out, so that a
 * change of the code that would trade the rule in another way is refused. What only
 * `behaviourChecksum` notices, the test beside this file refuses.
 */
export const PAPER_RUN_PLAN: Extract<BotPlan, { kind: "rule" }> = {
  kind: "rule",
  rule,
  counted: true,
  checksum: "r1-0775dd047fd7e11d9416153f8c41",
}

/** No loss ends the run. Only the cash of its account makes an order smaller than `PAPER_RUN.contracts`. */
export const PAPER_RUN_LIMITS = {
  ...PAPER_LIMITS,
  maxOrderContracts: PAPER_RUN.contracts,
  // Every turn of one window. No contract costs more than a dollar with its fee.
  maxMarketLoss: rule.maxEntries * PAPER_RUN.contracts * DOLLAR,
  maxOpenLoss: null,
  maxDailyLoss: null,
  maxTotalLoss: null,
  maxDrawdown: null,
} satisfies RiskLimits

/** The money settings that open its account. The size of the trades is the rule's. */
export const paperRunMoney = (openedTs: number): BotMoney => ({
  ...DEFAULT_MONEY,
  bankroll: PAPER_RUN.bankroll,
  openedTs,
  sizing: { kind: "contracts", contracts: PAPER_RUN.contracts },
})

/** When the paper run in these commands began. Null when they hold none. */
export const paperRunStart = ({
  mode,
  plan,
  money,
}: Pick<BotControl, "mode" | "plan" | "money">): number | null =>
  mode === "paper" &&
  plan?.kind === "rule" &&
  plan.counted &&
  plan.checksum === PAPER_RUN_PLAN.checksum &&
  money !== null &&
  money.openedTs > 0
    ? money.openedTs
    : null

/**
 * Whether this run began with the lines from before 30 December 2026: 90 days, a
 * sum in dollars, and a fall that ends it. It goes on with its limits until the
 * next start, which begins a new run.
 */
export const hasOldLines = ({ limits }: Pick<BotControl, "limits">): boolean =>
  limits.maxDrawdown !== null
