/**
 * The state of a leg on the bench: one strategy version on one series of contracts. It is
 * worked out from what is stored each time somebody reads it, so it never disagrees with the
 * bots and the judge. Nothing acts on it: no stake, order, setting or bot changes by it.
 *
 * Every state has one condition. The first one of `BENCH_STATES` that holds is the state, and
 * what else is true of the leg is told in `also`. Source of the states: issue 419 of
 * ktrader-data, part 2. Experiments have no series yet, so they are no leg.
 */
import { type BenchBot, benchBotNames, benchBotNote } from "./bots"
import { FILLED_ON_PAPER, PROGRAMS_AGREE_WITHIN_CENTS } from "./settings"
import { isResting, restLine, sharePercent, stakePercent } from "./stake"
import type { BenchSource, BenchState } from "./states"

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
    | "real_bot_is_not_known"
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

const percent = (share: number): string => `${sharePercent(share).toString()}%`

const has = (bots: readonly BenchBot[]): string =>
  `${benchBotNames(bots)} ${bots.length === 1 ? "has" : "have"} it`

function stakeText({ stake, report }: BenchBot): string {
  const now = stakePercent(stake)
  const began = stake.now === stake.began ? "" : percent(stake.began)
  // What a silent bot said last is the newest that there is, and may be over.
  const [is, when] =
    report.how === "silent" ? ["was", " when it last reported"] : ["is", ""]
  return now === null
    ? "Its stake now is not known."
    : `Its stake ${is} ${now.toString()}% of a whole one${when}${began === "" ? "" : `, and began at ${began}`}.`
}

/** `benchBotNote` of each, and whether it is on where nobody knows. By name when there are several. */
const notesOn = (bots: readonly BenchBot[]): string[] =>
  bots.flatMap((bot) => {
    const name = bots.length === 1 ? undefined : bot.name
    return [
      bot.isOn === null
        ? `Whether ${name === undefined ? "it" : `"${name}"`} is on is not known.`
        : null,
      benchBotNote(bot, name),
    ].filter((one) => one !== null)
  })

/** The bot whose stake stands highest. One that does not say is no lower than the others. */
export const highest = (bots: readonly BenchBot[]): BenchBot | undefined =>
  bots.reduce<BenchBot | undefined>(
    (best, bot) =>
      best === undefined ||
      (bot.stake.now ?? Infinity) > (best.stake.now ?? Infinity)
        ? bot
        : best,
    undefined
  )

/** What a source that could not be read leaves open about a leg, by the state that the others give it. */
const LEFT_OPEN: Readonly<
  Partial<Record<BenchSource, { text: string; states: readonly BenchState[] }>>
> = {
  real_bots: {
    text: "Not every bot with real money could be read, so it may be live.",
    states: ["resting", "ready", "candidate", "paper", "retired", "idle"],
  },
  // A candidate without a standing says it of itself (`judgeFact`).
  judge: {
    text: "What the judge keeps could not be read, so it may be a candidate or ready.",
    states: ["paper", "retired", "idle"],
  },
  paper_bots: {
    text: "Not every paper bot could be read, so one may have it.",
    states: ["retired", "idle"],
  },
  versions: {
    text: "Which versions were given up could not be read, so it may be one of them.",
    states: ["idle"],
  },
}

/** Whether the leg may stand further than `state`, because a source that could tell did not answer. */
export const isLeftOpen = (
  state: BenchState,
  unread: readonly BenchSource[]
): boolean =>
  unread.some((source) => LEFT_OPEN[source]?.states.includes(state) === true)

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
      return fact("judge_has_it", "How its trial stands is not told.", at, why)
    case "unknown":
      return fact(
        "judge_has_it",
        "How its trial stands could not be read.",
        at,
        why
      )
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
    want: sharePercent(FILLED_ON_PAPER),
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
  { bots, candidate }: BenchEvidence,
  unread: readonly BenchSource[]
): BenchNeed[] {
  /** None, as far as this source can say it. */
  const none = (source: BenchSource): number | null =>
    unread.includes(source) ? null : 0
  switch (state) {
    case "idle":
      return [
        { text: "A paper bot that has it", have: none("paper_bots"), want: 1 },
      ]
    case "paper":
      return [
        {
          text: `A ${candidate?.standing === "ended" ? "new " : ""}place on the list of the judge`,
          have: none("judge"),
          want: 1,
        },
      ]
    case "candidate":
      return [...(candidate ? [judgeNeed(candidate)] : []), ...NOT_WORKED_OUT]
    case "ready":
      return [
        {
          text: "A bot with real money that is on",
          have: bots.some(({ side, isOn }) => side === "real" && isOn === null)
            ? null
            : none("real_bots"),
          want: 1,
        },
        ...NOT_WORKED_OUT,
      ]
    case "resting": {
      const stake = highest(onMoneyOf(bots))?.stake
      return stake === undefined
        ? []
        : [
            {
              text: "Stake in percent of a whole one",
              have: stakePercent(stake),
              want: sharePercent(restLine(stake)),
            },
          ]
    }
    case "live":
    case "retired":
      return []
  }
}

/** The bots with real money that are on. */
export const onMoneyOf = (bots: readonly BenchBot[]): BenchBot[] =>
  bots.filter(({ side, isOn }) => side === "real" && isOn === true)

/** Why the leg is in none of the states, as far as the bots can say it. */
function idleText(
  bots: readonly BenchBot[],
  unread: readonly BenchSource[]
): string {
  const isOpen =
    unread.includes("real_bots") ||
    unread.includes("paper_bots") ||
    bots.some(({ isOn }) => isOn === null)
  if (bots.length === 0)
    return isOpen ? "Whether a bot has it is not known." : "It is on no bot."
  return isOpen
    ? "Whether a bot trades it now is not known."
    : "No bot trades it now."
}

/** @param unread What could not be read. A leg may then stand further than the rest says, and its text says so. */
export function benchLegState(
  evidence: BenchEvidence,
  unread: readonly BenchSource[]
): BenchStanding {
  const { bots, candidate, givenUp } = evidence
  const real = bots.filter(({ side }) => side === "real")
  const onMoney = onMoneyOf(bots)
  const off = real.filter(({ isOn }) => isOn === false)
  const notKnown = real.filter(({ isOn }) => isOn === null)
  const paper = bots.filter(({ side }) => side === "paper")
  const top = highest(onMoney)
  const judged = candidate && judgeFact(candidate)

  const holds: [BenchState, BenchFact][] = []
  if (top !== undefined) {
    const texts = [
      `${has(onMoney)} with real money.`,
      stakeText(top),
      ...notesOn(onMoney),
    ]
    holds.push(
      onMoney.every(({ stake }) => isResting(stake))
        ? [
            "resting",
            fact(
              "stake_below_rest",
              ...texts,
              // The line of this stake, which may have begun below the usual one.
              `Below ${percent(restLine(top.stake))} it rests.`
            ),
          ]
        : ["live", fact("real_bot_trades_it", ...texts)]
    )
  }
  if (judged && judged.condition !== "judge_ended_it")
    holds.push([
      judged.condition === "judge_said_yes" ? "ready" : "candidate",
      judged,
    ])
  if (paper.length > 0) {
    const isAllOff = paper.every(({ isOn }) => isOn === false)
    holds.push([
      "paper",
      fact(
        "paper_bot_has_it",
        `${has(paper)} on paper${isAllOff ? `, and ${paper.length === 1 ? "is" : "are"} off` : ""}.`,
        ...notesOn(paper)
      ),
    ])
  }
  if (givenUp)
    holds.push([
      "retired",
      fact("given_up", `${GIVEN_UP[givenUp.how]}.`, givenUp.why),
    ])

  const facts: BenchFact[] = [
    ...(notKnown.length > 0
      ? [
          fact(
            "real_bot_is_not_known",
            `${has(notKnown)} with real money.`,
            ...notesOn(notKnown)
          ),
        ]
      : []),
    ...(off.length > 0
      ? [
          fact(
            "real_bot_is_off",
            `${has(off)} in the plan for real money, and ${off.length === 1 ? "is" : "are"} off.`
          ),
        ]
      : []),
    ...(judged?.condition === "judge_ended_it" ? [judged] : []),
  ]
  const [first, ...rest] = holds
  const [state, because] = first ?? [
    "idle" as const,
    fact("no_bot_trades_it", idleText(bots, unread)),
  ]
  const leftOpen = unread.flatMap((source) => {
    const open = LEFT_OPEN[source]
    return open?.states.includes(state) ? [open.text] : []
  })
  return {
    state,
    because: fact(because.condition, because.text, ...leftOpen),
    also: [...rest.map(([, one]) => one), ...facts],
    needs: needsOf(state, evidence, unread),
  }
}
