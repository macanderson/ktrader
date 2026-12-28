/**
 * Whether trading with real money may start.
 *
 * Every check has to pass, and nobody can skip one. They ask whether the bot is in
 * working order and whether the owner has accepted what may be lost. They do not ask
 * how long a rule was tried or how well it did: `liveEvidence` shows that, and it
 * never blocks.
 *
 * Whatever is missing or makes no sense counts as a no.
 *
 * For whoever connects this to the bot:
 *
 * - Ask before a run starts, not during one. An open position lowers the cash, so the
 *   check of the cash can fail in the middle of a run that is in order.
 * - The checks do not see money at risk in open positions. The order limits do:
 *   `checkOrder` counts everything open against the limits of the run. So work out
 *   `budgetLeft` once, when the run starts, and let neither `maxTotalLoss` nor
 *   `maxDrawdown` of the run be higher. `maxTotalLoss` alone is not enough. A new run
 *   carries over the profit of the same day, and the total loss is counted from below
 *   that profit, although the budget has counted it already. The fall from the best
 *   point is counted from where the run starts.
 * - No limit can undo what is held already. Do not start a run under a new acceptance
 *   while positions from under another one are open.
 * - The order size in force is the smaller of the accepted one and the owner's limit.
 *   `combineLimits` takes the smaller of each pair.
 */
import type { Micros } from "../units"
import { budgetLeft, readAcceptance, readBooks } from "./budget"
import type { LiveBooks, Part, RiskAcceptance } from "./budget"
import { copyOf, isCommit, isMoment, isRuleChecksum, isWhole } from "./values"
import type { Copy } from "./values"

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
  /** The full commit hash, as in `LiveFacts`. */
  codeVersion: string
  passedTs: number
}

/** What the exchange says about the account. */
export interface CheckedAccount {
  /** Whether it holds exactly the positions that the bot's books hold. */
  positionsMatch: boolean
  cash: Micros
  checkedTs: number
}

/** Everything the checks look at. Times are epoch milliseconds. */
export interface LiveFacts {
  now: number
  /** The bot's own switch, `BOT_ALLOW_LIVE`. */
  allowLive: boolean
  acceptance: RiskAcceptance | null
  /** Before the first run with real money these are books with nothing booked. Null means that they could not be read. */
  books: LiveBooks | null
  /**
   * `ruleChecksum(plan.rule)`, worked out by the code that is running. Not the
   * `checksum` that the plan claims: that one says what was frozen once, not what
   * this code would trade.
   */
  planChecksum: string | null
  /**
   * The commit that would trade, as `git rev-parse HEAD` prints it: all 40 digits.
   * The server builds the bot from such a commit. A short hash, a branch or a version
   * number can stand for more than one code, so none of them counts.
   */
  codeVersion: string
  rehearsal: PassedTrial | null
  stopDrill: PassedTrial | null
  account: CheckedAccount | null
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

type Answer = Pick<LiveCheck, "ok" | "reason">
const yes = (reason: string): Answer => ({ ok: true, reason })
const no = (reason: string): Answer => ({ ok: false, reason })

/**
 * Every check, always all of them and always in this order. Real money may start only
 * when each one is ok.
 */
export function liveChecks(facts: LiveFacts): LiveCheck[] {
  const copy = readFacts(facts)
  return CHECKS.map(({ id, look }) => ({ id, ...look(copy) }))
}

/** The facts, each field read once. The checks see nothing else. */
interface Facts extends Copy<
  "now" | "allowLive" | "planChecksum" | "codeVersion" | "learnedTs"
> {
  acceptance: Part<RiskAcceptance>
  books: Part<LiveBooks>
  /** Null when there is none. */
  rehearsal: Copy<keyof PassedTrial> | null
  stopDrill: Copy<keyof PassedTrial> | null
  account: Copy<keyof CheckedAccount> | null
}

function readFacts(facts: unknown): Facts {
  const { acceptance, books, rehearsal, stopDrill, account, ...single } =
    copyOf(facts, [
      "now",
      "allowLive",
      "acceptance",
      "books",
      "planChecksum",
      "codeVersion",
      "rehearsal",
      "stopDrill",
      "account",
      "learnedTs",
    ])
  const trial = (value: unknown): Facts["rehearsal"] =>
    value == null ? null : copyOf(value, ["codeVersion", "passedTs"])
  return {
    ...single,
    acceptance: readAcceptance(acceptance),
    books: readBooks(books),
    rehearsal: trial(rehearsal),
    stopDrill: trial(stopDrill),
    account:
      account == null
        ? null
        : copyOf(account, ["positionsMatch", "cash", "checkedTs"]),
  }
}

/** What is wrong with the time at which something happened. Null when nothing is. */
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

type Look = (facts: Facts) => Answer

/** For the checks that go by the acceptance. Without a valid one they all fail. */
const withAcceptance =
  (look: (acceptance: RiskAcceptance, facts: Facts) => Answer): Look =>
  (facts) => {
    const { acceptance, now } = facts
    if (acceptance === "missing") return no("No loss budget has been accepted.")
    if (acceptance === "broken")
      return no("The accepted loss budget is incomplete or makes no sense.")
    const problem = timeProblem(
      "The accepted loss budget",
      acceptance.acceptedTs,
      now
    )
    return problem === null ? look(acceptance, facts) : no(problem)
  }

/** For the checks that go by what is left of the budget. */
const withBudgetLeft = (
  look: (left: Micros, acceptance: RiskAcceptance, facts: Facts) => Answer
): Look =>
  withAcceptance((acceptance, facts) => {
    const { books } = facts
    if (books === "missing")
      return no("The books of the runs with real money are missing.")
    if (books === "broken")
      return no("The books of the runs with real money make no sense.")
    if (books.acceptanceId !== acceptance.id)
      return no(
        "The books of the runs with real money belong to another loss budget."
      )
    const left = budgetLeft(acceptance, books)
    return left > 0
      ? look(left, acceptance, facts)
      : no("The loss budget is used up.")
  })

/** For the checks that go by the account. What it held some time ago proves nothing. */
const withAccount =
  (look: (account: Copy<keyof CheckedAccount>, facts: Facts) => Answer): Look =>
  (facts) => {
    const { account, now } = facts
    if (account === null) return no("The account has not been checked.")
    const problem = timeProblem(
      "The check of the account",
      account.checkedTs,
      now,
      { ms: ACCOUNT_CHECK_MAX_AGE_MS, words: "5 minutes" }
    )
    return problem === null ? look(account, facts) : no(problem)
  }

/** A trial counts only for the code that passed it. */
const passedTrial =
  (what: string, key: "rehearsal" | "stopDrill"): Look =>
  ({ codeVersion, now, [key]: trial }) => {
    if (!isCommit(codeVersion))
      return no("The commit of the code that would trade is not known.")
    if (trial === null) return no(`The ${what} has not been passed yet.`)
    if (!isCommit(trial.codeVersion))
      return no(`The record of the ${what} does not name a commit.`)
    if (trial.codeVersion !== codeVersion)
      return no(`The ${what} was passed by other code than would trade.`)
    const problem = timeProblem(
      `The record of the ${what}`,
      trial.passedTs,
      now
    )
    return problem === null
      ? yes(`The ${what} was passed by the code that would trade.`)
      : no(problem)
  }

const CHECKS: readonly { id: LiveCheckId; look: Look }[] = [
  {
    id: "allowed",
    look: ({ allowLive }) => {
      if (allowLive === true)
        return yes("Real money is allowed in the bot's environment.")
      return allowLive === false
        ? no("Real money is not allowed in the bot's environment.")
        : no("It is not known whether the bot's environment allows real money.")
    },
  },
  {
    id: "acceptance",
    look: withAcceptance(() => yes("A loss budget has been accepted.")),
  },
  {
    id: "order_size",
    look: withAcceptance(({ maxOrderContracts }) =>
      maxOrderContracts <= LIVE_MAX_ORDER_CONTRACTS
        ? yes(
            `The accepted order size is at most ${LIVE_MAX_ORDER_CONTRACTS} contracts.`
          )
        : no(
            `The accepted order size is ${maxOrderContracts} contracts, and at most ${LIVE_MAX_ORDER_CONTRACTS} are allowed.`
          )
    ),
  },
  {
    id: "rule",
    look: withAcceptance(({ ruleChecksum }, { planChecksum }) => {
      if (planChecksum == null)
        return no("The rule in the plan has no checksum.")
      if (!isRuleChecksum(planChecksum))
        return no("The checksum of the rule in the plan makes no sense.")
      return planChecksum === ruleChecksum
        ? yes("The loss budget was accepted for the rule in the plan.")
        : no(
            "The loss budget was accepted for another rule than the one in the plan."
          )
    }),
  },
  {
    id: "budget",
    look: withBudgetLeft((left, { budget }) =>
      yes(
        left === budget
          ? "All of the loss budget is left."
          : "Part of the loss budget is left."
      )
    ),
  },
  { id: "rehearsal", look: passedTrial("rehearsal", "rehearsal") },
  { id: "stop_drill", look: passedTrial("stop drill", "stopDrill") },
  {
    id: "positions",
    look: withAccount(({ positionsMatch }) => {
      if (positionsMatch === true)
        return yes("The account holds the same positions as the bot's books.")
      return positionsMatch === false
        ? no("The account does not hold the same positions as the bot's books.")
        : no(
            "It is not known whether the account holds the same positions as the bot's books."
          )
    }),
  },
  {
    // A budget that the account cannot pay for is not the amount that was really accepted.
    // Cash tied up in open positions does not count, because the facts do not say how much that is.
    id: "cash",
    look: withAccount(({ cash }, facts) =>
      isWhole(cash)
        ? withBudgetLeft((left) =>
            cash >= left
              ? yes(
                  "The cash in the account covers what is left of the loss budget."
                )
              : no(
                  "The cash in the account does not cover what is left of the loss budget."
                )
          )(facts)
        : no("The cash in the account is not known.")
    ),
  },
  {
    id: "weights",
    look: ({ learnedTs, now }) => {
      if (learnedTs == null) return no("There are no learned weights.")
      const problem = timeProblem(
        "The last update of the learned weights",
        learnedTs,
        now,
        { ms: LEARNED_MAX_AGE_MS, words: "36 hours" }
      )
      return problem === null
        ? yes("The learned weights are fresh.")
        : no(problem)
    },
  },
]
