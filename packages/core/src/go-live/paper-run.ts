/**
 * The 90-day paper run: one frozen rule, one paper account and two lines that were
 * set before it began. The owner accepted the lines on 29 December 2026. They are
 * not moved while a run is on.
 *
 * It passes with enough profit at the end, and it stops early when it falls too far
 * from its best point. It says nothing about real money: that has checks of its own.
 */
import type { BotControl, BotPlan } from "../bot"
import { DEFAULT_MONEY, PAPER_LIMITS } from "../money"
import type { BotMoney } from "../money"
import type { RiskLimits } from "../orders"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/every-minute"
import { CONTRACT, cost, DOLLAR, priceFromCents } from "../units"
import type { Micros } from "../units"

const DAY_MS = 24 * 3_600_000

export const PAPER_RUN = {
  days: 90,
  /** In every order. */
  contracts: 100,
  /** What the paper account starts with. After the largest fall it still pays for two full windows, so cash never decides. */
  bankroll: 10_000 * DOLLAR,
  /** The profit after fees that it needs at the end. */
  passProfit: 2_554 * DOLLAR,
  /** It stops when it is this far below its best point. */
  stopFall: 3_609 * DOLLAR,
} as const

const rule: Rule = {
  ...EVERY_MINUTE.rule,
  size: { kind: "contracts", contracts: PAPER_RUN.contracts },
}

/**
 * The frozen plan. The checksum is written down here and not worked out, so that a
 * change of the code that would trade the rule in another way is refused.
 */
export const PAPER_RUN_PLAN: Extract<BotPlan, { kind: "rule" }> = {
  kind: "rule",
  rule,
  counted: true,
  checksum: "r1-0775dd047fd7e11d9416153f8c41",
}

/** The fall from the best point is the only loss that ends the run. */
export const PAPER_RUN_LIMITS = {
  ...PAPER_LIMITS,
  maxOrderContracts: PAPER_RUN.contracts,
  // Every turn of one window. No contract costs more than a dollar with its fee.
  maxMarketLoss: rule.maxEntries * PAPER_RUN.contracts * DOLLAR,
  maxOpenLoss: PAPER_RUN.bankroll,
  maxDailyLoss: PAPER_RUN.bankroll,
  maxTotalLoss: PAPER_RUN.bankroll,
  maxDrawdown: PAPER_RUN.stopFall,
} satisfies RiskLimits

/** The money settings that open its account. The size of the trades is the rule's. */
export const paperRunMoney = (openedTs: number): BotMoney => ({
  ...DEFAULT_MONEY,
  bankroll: PAPER_RUN.bankroll,
  openedTs,
  sizing: { kind: "contracts", contracts: PAPER_RUN.contracts },
})

/** When the 90-day run in these commands began. Null when they hold none. */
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

export type PaperRunState =
  | "running"
  /** The 90 days are over, with enough profit. */
  | "passed"
  /** The 90 days are over, without it. */
  | "missed"
  /** It fell as far as it may. */
  | "stopped"

export interface PaperRunProgress {
  state: PaperRunState
  endsTs: number
  /** Days that are left, the one under way included. */
  daysLeft: number
  /** Profit that is still missing. 0 when there is enough. */
  toPass: Micros
  /** How much further it may fall. */
  toStop: Micros
}

/** What the smallest order costs, before its fee. */
const SMALLEST_ORDER = cost(
  priceFromCents(rule.filters.price.min),
  PAPER_RUN.contracts * CONTRACT
)

/**
 * How the run stands. An order is only sent when its whole loss still fits above
 * the stop line, so the fall comes to rest just before the line. That is why the run
 * has stopped as soon as not even the smallest order fits.
 *
 * @param profit After fees, since the paper account was opened.
 * @param fall How far that profit is below its best point.
 */
export function judgePaperRun({
  startedTs,
  now,
  profit,
  fall,
}: {
  startedTs: number
  now: number
  profit: Micros
  fall: Micros
}): PaperRunProgress {
  const endsTs = startedTs + PAPER_RUN.days * DAY_MS
  const toStop = Math.max(0, PAPER_RUN.stopFall - fall)
  const isOver = !(now < endsTs)
  return {
    // Asked this way round, a number that is broken never passes.
    state: !(toStop >= SMALLEST_ORDER)
      ? "stopped"
      : !isOver
        ? "running"
        : profit >= PAPER_RUN.passProfit
          ? "passed"
          : "missed",
    endsTs,
    daysLeft: isOver
      ? 0
      : Math.min(PAPER_RUN.days, Math.ceil((endsTs - now) / DAY_MS)),
    toPass: Math.max(0, PAPER_RUN.passProfit - profit),
    toStop,
  }
}
