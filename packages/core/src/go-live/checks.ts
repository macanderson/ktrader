/**
 * Whether trading with real money may start.
 *
 * Every check has to pass, and nobody can skip one. They ask whether the bot is in
 * working order and whether the owner has accepted what may be lost. They do not ask
 * how long a rule was tried or how well it did: `liveEvidence` shows that, and it
 * never blocks.
 *
 * Whatever is missing or makes no sense counts as a no.
 */
import type { Micros } from "../units"
import { budgetLeft, isSoundAcceptance, isSoundBooks } from "./budget"
import type { LiveBooks, RiskAcceptance } from "./budget"
import { isMoment, isName, isRecord, isWhole } from "./values"
import type { Unchecked } from "./values"

/** The most contracts in one order with real money. */
export const LIVE_MAX_ORDER_CONTRACTS = 10
/** The account may have been compared with the bot's books this long ago. */
export const ACCOUNT_CHECK_MAX_AGE_MS = 5 * 60_000
/** The learner runs every night. A day and a half allows for a late night, not for a missed one. */
export const LEARNED_MAX_AGE_MS = 36 * 3_600_000
/** Clocks differ a little. A time from further in the future is a mistake. The order limits allow the same. */
export const CLOCK_SLACK_MS = 1_000

/** A trial that was passed, and the version of the code that passed it. */
export interface PassedTrial {
  codeVersion: string
  passedTs: number
}

/** Everything the checks look at. */
export interface LiveFacts {
  now: number
  /** The bot's own switch, `BOT_ALLOW_LIVE`. */
  allowLive: boolean
  acceptance: RiskAcceptance | null
  /** Before the first run with real money these are books with nothing booked. Null means that they could not be read. */
  books: LiveBooks | null
  /** The checksum of the rule in the plan. */
  planChecksum: string | null
  /** The version of the code that would trade. */
  codeVersion: string
  rehearsal: PassedTrial | null
  stopDrill: PassedTrial | null
  /** What the exchange says about the account. */
  account: {
    /** Whether it holds exactly the positions that the bot's books hold. */
    positionsMatch: boolean
    cash: Micros
    checkedTs: number
  } | null
  /** When the learned weights were last worked out. */
  learnedTs: number | null
}

export type LiveCheckId =
  | "allowed"
  | "acceptance"
  | "order_size"
  | "rule"
  | "budget"
  | "rehearsal"
  | "stop_drill"
  | "positions"
  | "cash"
  | "weights"

export interface LiveCheck {
  id: LiveCheckId
  ok: boolean
  /** One plain sentence: what is in order, or what is in the way. */
  reason: string
}

/** The facts as they arrive. */
type Facts = Unchecked<LiveFacts>
/** What is in the way, in one sentence. Null when nothing is. */
type Look = (facts: Facts) => string | null

/**
 * Every check, always all of them and always in this order. Real money may start only
 * when each one is ok.
 */
export function liveChecks(facts: LiveFacts): LiveCheck[] {
  return CHECKS.map(({ id, passed, look }) => {
    let problem: string | null
    try {
      problem = look(facts)
    } catch {
      // Broken input can fail in a way that no check has thought of. That is a no as well.
      problem = "The facts for this check could not be read."
    }
    return { id, ok: problem === null, reason: problem ?? passed }
  })
}

/** What is wrong with the time at which something happened. */
function timeProblem(
  what: string,
  ts: unknown,
  now: unknown,
  oldest?: { ms: number; words: string }
): string | null {
  if (!isMoment(now)) return "The current time is not known."
  if (!isMoment(ts)) return `${what} has no valid time.`
  if (ts > now + CLOCK_SLACK_MS) return `${what} is dated in the future.`
  return oldest && now - ts > oldest.ms
    ? `${what} is more than ${oldest.words} old.`
    : null
}

/** For the checks that go by the acceptance. Without a valid one they all fail. */
const withAcceptance =
  (look: (acceptance: RiskAcceptance, facts: Facts) => string | null): Look =>
  (facts) => {
    const { acceptance, now } = facts
    if (acceptance == null) return "No loss budget has been accepted."
    if (!isSoundAcceptance(acceptance))
      return "The accepted loss budget is incomplete or makes no sense."
    return (
      timeProblem("The accepted loss budget", acceptance.acceptedTs, now) ??
      look(acceptance, facts)
    )
  }

/** For the checks that go by the account. What it held some time ago proves nothing. */
const withAccount =
  (
    look: (
      account: Unchecked<NonNullable<LiveFacts["account"]>>,
      facts: Facts
    ) => string | null
  ): Look =>
  (facts) => {
    const { account, now } = facts
    if (!isRecord(account)) return "The account has not been checked."
    return (
      timeProblem("The check of the account", account.checkedTs, now, {
        ms: ACCOUNT_CHECK_MAX_AGE_MS,
        words: "5 minutes",
      }) ?? look(account, facts)
    )
  }

/** A trial counts only for the code that passed it. */
const passedTrial =
  (what: string, key: "rehearsal" | "stopDrill"): Look =>
  (facts) => {
    const { codeVersion, now, [key]: trial } = facts
    if (!isName(codeVersion))
      return "The version of the code that would trade is not known."
    if (!isRecord(trial)) return `${what} has not been passed yet.`
    if (trial.codeVersion !== codeVersion)
      return `${what} was not passed by the version of the code that would trade.`
    return timeProblem(what, trial.passedTs, now)
  }

const CHECKS: readonly {
  id: LiveCheckId
  /** The sentence when nothing is in the way. */
  passed: string
  look: Look
}[] = [
  {
    id: "allowed",
    passed: "Real money is allowed in the bot's environment.",
    look: ({ allowLive }) =>
      allowLive === true
        ? null
        : "Real money is not allowed in the bot's environment.",
  },
  {
    id: "acceptance",
    passed: "A loss budget has been accepted.",
    look: withAcceptance(() => null),
  },
  {
    id: "order_size",
    passed: `The accepted order size is at most ${LIVE_MAX_ORDER_CONTRACTS} contracts.`,
    look: withAcceptance(({ maxOrderContracts }) =>
      maxOrderContracts <= LIVE_MAX_ORDER_CONTRACTS
        ? null
        : `The accepted order size is ${maxOrderContracts} contracts, and at most ${LIVE_MAX_ORDER_CONTRACTS} are allowed.`
    ),
  },
  {
    id: "rule",
    passed: "The loss budget was accepted for the rule in the plan.",
    look: withAcceptance(({ ruleChecksum }, { planChecksum }) => {
      if (!isName(planChecksum)) return "The plan names no frozen rule."
      return planChecksum === ruleChecksum
        ? null
        : "The loss budget was accepted for another rule than the one in the plan."
    }),
  },
  {
    id: "budget",
    passed: "Part of the loss budget is left.",
    look: withAcceptance((acceptance, { books }) => {
      if (!isSoundBooks(books))
        return "The books of the runs with real money are missing or make no sense."
      if (books.acceptanceId !== acceptance.id)
        return "The books of the runs with real money belong to another loss budget."
      return budgetLeft(acceptance, books) > 0
        ? null
        : "The loss budget is used up."
    }),
  },
  {
    id: "rehearsal",
    passed: "The rehearsal was passed by the code that would trade.",
    look: passedTrial("The rehearsal", "rehearsal"),
  },
  {
    id: "stop_drill",
    passed: "The stop drill was passed by the code that would trade.",
    look: passedTrial("The stop drill", "stopDrill"),
  },
  {
    id: "positions",
    passed: "The account holds the same positions as the bot's books.",
    look: withAccount(({ positionsMatch }) =>
      positionsMatch === true
        ? null
        : "The account does not hold the same positions as the bot's books."
    ),
  },
  {
    // A budget that the account cannot pay for is not the amount that was really accepted.
    // Cash tied up in open positions does not count, because the facts do not say how much that is.
    id: "cash",
    passed: "The cash in the account covers what is left of the loss budget.",
    look: withAccount(({ cash }, facts) => {
      if (!isWhole(cash)) return "The cash in the account is not known."
      return withAcceptance((acceptance, { books }) => {
        const left = isSoundBooks(books) ? budgetLeft(acceptance, books) : 0
        if (left <= 0) return "No loss budget is left for the cash to cover."
        return cash >= left
          ? null
          : "The cash in the account does not cover what is left of the loss budget."
      })(facts)
    }),
  },
  {
    id: "weights",
    passed: "The learned weights are fresh.",
    look: ({ learnedTs, now }) =>
      learnedTs == null
        ? "There are no learned weights."
        : timeProblem(
            "The last update of the learned weights",
            learnedTs,
            now,
            {
              ms: LEARNED_MAX_AGE_MS,
              words: "36 hours",
            }
          ),
  },
]
