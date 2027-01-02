/**
 * The state of a leg on the bench: one strategy version on one series of contracts. It is
 * worked out from what is stored each time somebody reads it, so it never disagrees with the
 * bots and the judge. Nothing acts on it: no stake, order, setting or bot changes by it.
 *
 * Every state has one condition. The first one of `BENCH_STATES` that holds is the state, and
 * what else is true of the leg is told in `also`. Source of the states: issue 419 of
 * ktrader-data, part 2. Experiments have no series yet, so they are no leg.
 */
import {
  FILLED_ON_PAPER,
  PROGRAMS_AGREE_WITHIN_CENTS,
  REST_BELOW,
} from "./settings"
import type { BenchStake } from "./stake"

/** The furthest first: of several that hold, the first is the state. */
export const BENCH_STATES = [
  /** Trades real money. */
  "live",
  /** Trades real money with no stake worth naming, because its results took it away. */
  "resting",
  /** The judge of the candidates said yes. */
  "ready",
  /** Written down for the judge. Only markets that open later count. */
  "candidate",
  /** A paper bot trades it. */
  "paper",
  /** Given up, and no bot trades it. */
  "retired",
  /** None of these. */
  "idle",
] as const
export type BenchState = (typeof BENCH_STATES)[number]

/** A bot that trades the leg, or will from its next start on. */
export interface BenchBot {
  id: string
  name: string
  side: "paper" | "real"
  /** Whether it may trade now: started, and not stopped since. */
  isOn: boolean
  /** Whether the run under way trades the leg. */
  isRunning: boolean
  stake: BenchStake
}

/** How the judge of the candidates stands with the leg: `candidate-standing.ts` of `@ktrader/live`. */
export interface BenchCandidate {
  place: number
  /** `withheld`: whoever reads may not know yet. `unknown`: the judge's record cannot be read. */
  standing: "not_met" | "running" | "earned" | "ended" | "withheld" | "unknown"
  /** What a stake of 1 on its claim has become, and what it has to become. Null when not known, or not told to whoever reads. */
  wealth: number | null
  needs: number | null
  /** Why the judge ended the test or why the standing is not told, as sentences. */
  why: string | null
}

export interface BenchGivenUp {
  how: "withdrawn" | "retired" | "deleted"
  why: string | null
}

/** What the state of a leg follows from. */
export interface BenchEvidence {
  bots: readonly BenchBot[]
  candidate: BenchCandidate | null
  givenUp: BenchGivenUp | null
}

/** One thing that is true of a leg, with its numbers. */
export interface BenchFact {
  condition:
    | "real_bot_trades_it"
    | "stake_below_rest"
    | "judge_said_yes"
    | "judge_has_it"
    | "paper_bot_has_it"
    | "given_up"
    | "no_bot_trades_it"
    | "real_bot_is_off"
    | "judge_ended_it"
  text: string
}

/** What is missing for the next state: "2.5 of 80". */
export interface BenchNeed {
  text: string
  /** Null: nobody works it out for a leg yet, or it cannot be told now. Never 0 in its place. */
  have: number | null
  want: number
}

export interface BenchStanding {
  state: BenchState
  because: BenchFact
  also: BenchFact[]
  needs: BenchNeed[]
}

/** To a tenth of a percent. */
const inPercent = (share: number): number => Math.round(share * 1_000) / 10
const percent = (share: number): string => `${inPercent(share).toString()}%`

const named = (bots: readonly BenchBot[]): string => {
  const names = bots.map(({ name }) => `"${name}"`)
  return names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")}, and ${names.at(-1) ?? ""}`
}

/** Whether the results took the stake away. One that the owner set this low is as it should be. */
const rests = ({ stake: { now, began } }: BenchBot): boolean =>
  now !== null && now < REST_BELOW && now < began

const stakeText = ({ stake: { now, began } }: BenchBot): string =>
  now === null
    ? "Its stake now is not known."
    : `Its stake is ${percent(now)} of a whole one${now === began ? "" : `, and began at ${percent(began)}`}.`

/** The bot whose stake stands highest. One that does not say is no lower than the others. */
const highest = (bots: readonly BenchBot[]): BenchBot | undefined =>
  bots.reduce<BenchBot | undefined>(
    (best, bot) =>
      best === undefined ||
      (bot.stake.now ?? Infinity) > (best.stake.now ?? Infinity)
        ? bot
        : best,
    undefined
  )

const GIVEN_UP: Readonly<Record<BenchGivenUp["how"], string>> = {
  withdrawn: "This version was withdrawn",
  retired: "Its strategy was given up",
  deleted: "It was deleted from the lists of strategies",
}

const fact = (
  condition: BenchFact["condition"],
  ...texts: (string | null)[]
): BenchFact => ({
  condition,
  text: texts.filter((text) => text !== null && text !== "").join(" "),
})

function judgeFact(candidate: BenchCandidate): BenchFact | null {
  const { place, standing, wealth, needs, why } = candidate
  const at = `Place ${place.toString()} on the list of the judge.`
  switch (standing) {
    case "earned":
      return fact("judge_said_yes", "The judge said yes.", at, why)
    case "ended":
      return fact("judge_ended_it", "The judge ended its trial.", at, why)
    case "not_met":
      return fact("judge_has_it", "The judge has not come to it yet.", at, why)
    case "running":
      return fact(
        "judge_has_it",
        wealth === null
          ? "It is on trial."
          : needs === null
            ? `It is on trial, and a stake of 1 on its claim has become ${figures(wealth)}.`
            : `It is on trial, with ${figures(wealth)} of the ${figures(needs)} that it needs.`,
        at,
        why
      )
    case "withheld":
    case "unknown":
      return fact("judge_has_it", "How its trial stands is not told.", at, why)
  }
}

/** Three figures: the evidence of a trial and what it needs differ by powers of ten. */
const figures = (amount: number): string =>
  Number(amount.toPrecision(3)).toString()

/**
 * What the issue asks for beside the judge's yes, and nobody works out for a leg yet. Its
 * trades named at a handover are left out: no handover names them.
 */
const NOT_WORKED_OUT: readonly BenchNeed[] = [
  {
    text: "Orders filled on paper, in percent of what the test assumed",
    have: null,
    want: inPercent(FILLED_ON_PAPER),
  },
  {
    text: `Programs that agree on it within ${PROGRAMS_AGREE_WITHIN_CENTS.toString()} cents a contract`,
    have: null,
    want: 2,
  },
  {
    text: "Measure of how it moves with the other strategies",
    have: null,
    want: 1,
  },
]

function judgeNeed({ standing, wealth, needs }: BenchCandidate): BenchNeed {
  const isTold = standing === "not_met" || standing === "running"
  return isTold && wealth !== null && needs !== null
    ? { text: "Evidence for the judge", have: wealth, want: needs }
    : { text: "A yes of the judge", have: null, want: 1 }
}

function needsOf(
  state: BenchState,
  { candidate }: BenchEvidence,
  onMoney: readonly BenchBot[]
): BenchNeed[] {
  switch (state) {
    case "idle":
      return [{ text: "A paper bot that has it", have: 0, want: 1 }]
    case "paper":
      return [{ text: "A place on the list of the judge", have: 0, want: 1 }]
    case "candidate":
      return [...(candidate ? [judgeNeed(candidate)] : []), ...NOT_WORKED_OUT]
    case "ready":
      return [
        { text: "A bot with real money that is on", have: 0, want: 1 },
        ...NOT_WORKED_OUT,
      ]
    case "resting": {
      const stake = highest(onMoney)?.stake
      return stake === undefined
        ? []
        : [
            {
              text: "Stake in percent of a whole one",
              have: stake.now === null ? null : inPercent(stake.now),
              want: inPercent(Math.min(REST_BELOW, stake.began)),
            },
          ]
    }
    case "live":
    case "retired":
      return []
  }
}

export function benchLegState(evidence: BenchEvidence): BenchStanding {
  const { bots, candidate, givenUp } = evidence
  const real = bots.filter(({ side }) => side === "real")
  const onMoney = real.filter(({ isOn }) => isOn)
  const off = real.filter(({ isOn }) => !isOn)
  const paper = bots.filter(({ side }) => side === "paper")
  const top = highest(onMoney)
  const isResting = onMoney.length > 0 && onMoney.every(rests)
  const judged = candidate && judgeFact(candidate)

  const holds: [BenchState, BenchFact][] = []
  if (top !== undefined)
    holds.push(
      isResting
        ? [
            "resting",
            fact(
              "stake_below_rest",
              `${named(onMoney)} ${onMoney.length === 1 ? "has" : "have"} it with real money.`,
              stakeText(top),
              `Below ${percent(REST_BELOW)} it rests.`
            ),
          ]
        : [
            "live",
            fact(
              "real_bot_trades_it",
              `${named(onMoney)} ${onMoney.length === 1 ? "has" : "have"} it with real money.`,
              stakeText(top)
            ),
          ]
    )
  if (judged && judged.condition !== "judge_ended_it")
    holds.push([
      judged.condition === "judge_said_yes" ? "ready" : "candidate",
      judged,
    ])
  if (paper.length > 0) {
    const isAllOff = paper.every(({ isOn }) => !isOn)
    holds.push([
      "paper",
      fact(
        "paper_bot_has_it",
        `${named(paper)} ${paper.length === 1 ? "has" : "have"} it on paper${isAllOff ? `, and ${paper.length === 1 ? "is" : "are"} off` : ""}.`
      ),
    ])
  }
  if (givenUp)
    holds.push([
      "retired",
      fact("given_up", `${GIVEN_UP[givenUp.how]}.`, givenUp.why),
    ])

  const facts: BenchFact[] = [
    ...(off.length > 0
      ? [
          fact(
            "real_bot_is_off",
            `${named(off)} ${off.length === 1 ? "has" : "have"} it in the plan for real money, and ${off.length === 1 ? "is" : "are"} off.`
          ),
        ]
      : []),
    ...(judged?.condition === "judge_ended_it" ? [judged] : []),
  ]
  const [first, ...rest] = holds
  const [state, because] = first ?? [
    "idle" as const,
    fact(
      "no_bot_trades_it",
      bots.length === 0 ? "It is on no bot." : "No bot trades it now."
    ),
  ]
  return {
    state,
    because,
    also: [...rest.map(([, one]) => one), ...facts],
    needs: needsOf(state, evidence, onMoney),
  }
}
