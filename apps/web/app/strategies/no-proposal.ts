/**
 * Why nothing is proposed for a strategy that a bot trades. The Strategies page and
 * `strategies_list` show the same `words`, and this is the only place that writes them.
 * What the tests say is judged in `judgePlaces` (`@ktrader/core/strategy/propose`). What
 * nobody can judge, because the bot, its plan or the tests are missing, is said here. No markup.
 */
import {
  type CatalogVersion,
  shortVersionName,
  versionOf,
} from "@ktrader/core/strategy/catalog"
import {
  judgePlaces,
  PROPOSAL_DAYS,
  type ProposalEvidence,
  type WhyNone,
} from "@ktrader/core/strategy/propose"
import { MOST_DAYS_BACK } from "@ktrader/core/strategy/recent"

import { marketName, nameInSentence } from "./markets"
import {
  askFor,
  type NoPlaces,
  type OfBot,
  placesOf,
  type ProposalBot,
  type ProposalReading,
} from "./proposals"

/** `unreadable`, `plan_lost`, `unknown_rule` and `tests_unread` are about the whole bot, every other one is about one strategy. */
export type NoProposalReason = WhyNone["kind"] | NoPlaces | "tests_unread"

export interface NoProposal extends OfBot {
  /** "Learned odds 12", or the name of the owner's rule. Null for a reason that is about the whole bot. */
  strategy: string | null
  /** `marketName` of every series that it trades there. */
  contracts: string[]
  reason: NoProposalReason
  /**
   * For `none_better`: how many other versions were compared, how many could not be yet, and how
   * many never can be, because no daily test follows them. Only with 0 of the last two is it the
   * best there is. Null for every other reason.
   */
  versions: {
    compared: number
    notCompared: number
    neverCompared: number
  } | null
  /** The reason in a sentence or two. They name neither the bot nor the strategy. */
  words: string
}

const WHOLE_BOT: Record<NoPlaces | "tests_unread", string> = {
  unreadable:
    "The bot could not be read, so nobody can tell what it trades. Try again in a minute.",
  plan_lost: "Its strategy is lost. Assign one again.",
  unknown_rule:
    "One of its rules is too old to be read. Assign its strategies again.",
  tests_unread: "The tests could not be read. Try again in a minute.",
}

/** @param contracts Of the place, to name one of several by. */
function wordsOf(
  why: WhyNone<CatalogVersion>,
  contracts: ReadonlyMap<string, string>
): string {
  const isOne = contracts.size < 2
  const on = (series: string): string =>
    isOne ? "" : ` on ${nameInSentence(contracts.get(series) ?? series)}`
  switch (why.kind) {
    case "not_in_catalog":
      return "A rule of your own has no other versions to compare it with."
    case "no_series":
      return "The bot's plan names no contracts for it, so there is no test to compare."
    case "no_other_version":
      return "There is no other version that would fit."
    case "bot_too_old":
      return `${shortVersionName(why.better)} did clearly better, but the bot on your server is too old for it. Update the bot first with "Move both bots" on the Bot page.`
    case "none_better": {
      const { compared, notCompared, neverCompared } = why
      const isAll = notCompared + neverCompared === 0
      const which = isAll
        ? `other version${compared === 1 ? "" : "s"}`
        : `version${compared === 1 ? "" : "s"} that could be compared`
      const verdict = [
        compared === 1
          ? `The one ${which}`
          : `None of the ${compared} ${which}`,
        compared === 1 ? "did not do clearly better" : "did clearly better",
        ...(isOne ? [] : ["on all its contracts"]),
      ].join(" ")
      return [
        `${verdict}.`,
        ...(notCompared > 0
          ? [`${notCompared} more cannot be compared yet.`]
          : []),
        ...(neverCompared > 0
          ? [
              `The daily tests cannot compare ${neverCompared} other${neverCompared === 1 ? "" : "s"}.`,
            ]
          : []),
      ].join(" ")
    }
    case "too_few_days":
      return `Too few shared days to compare${on(why.series)}: ${why.held} of ${PROPOSAL_DAYS.bar}.`
    case "tests_too_old":
      // As `areTooOld` measures it: the last whole day, by the dates of New York.
      return `The last full day of the tests${on(why.series)} is more than ${MOST_DAYS_BACK} days back, so nothing can be compared.`
    case "tests_sealed":
      return `The newest tests${on(why.series)} are kept unseen for agents until the January test has its result, so nothing can be compared.`
    case "never_tested":
      // No advice to watch them on paper: on most such contracts a bot can buy nothing (`hubOf` in
      // packages/live/src/live-desk.ts follows no index and no metal, and `onNight` takes Zcash's odds).
      return `The daily tests cannot compare its versions${on(why.series)}.`
  }
}

/**
 * One for each strategy of the bot that `proposalsFor` proposes nothing for, in the order of
 * the plan, or a single one for the whole bot.
 *
 * @param reading The bot as it was read. Null when it could not be.
 * @param evidence As for `proposalsFor`. Null when the tests could not be read.
 * @param gone The strategies that the owner deleted, by `bodyHash`.
 * @param titleOf What the pages call a rule that is not in the catalog, by `bodyHash`.
 */
export function noProposalsFor(
  { id, name, side }: ProposalBot,
  reading: ProposalReading | null,
  evidence: ProposalEvidence | null,
  gone: ReadonlySet<string> = new Set(),
  titleOf: (hash: string) => string | undefined = () => undefined
): NoProposal[] {
  const whose: OfBot = { side, bot: { id, name, side } }
  const whole = (reason: keyof typeof WHOLE_BOT): NoProposal[] => [
    {
      ...whose,
      ...{ strategy: null, contracts: [], reason, versions: null },
      words: WHOLE_BOT[reason],
    },
  ]
  const places = placesOf(reading)
  if (typeof places === "string") return whole(places)
  if (reading === null) return whole("unreadable")
  if (evidence === null) return whole("tests_unread")
  return judgePlaces(askFor(places, reading, evidence, gone)).flatMap(
    ({ place: { hash, rule, series }, why }) => {
      if (why === null) return []
      const version = versionOf(rule)
      const contracts = new Map(
        series.map((one) => [one, marketName(one, rule)])
      )
      return [
        {
          ...whose,
          strategy: version
            ? shortVersionName(version)
            : (titleOf(hash) ?? "A rule of your own"),
          contracts: [...contracts.values()],
          reason: why.kind,
          versions:
            why.kind === "none_better"
              ? {
                  compared: why.compared,
                  notCompared: why.notCompared,
                  neverCompared: why.neverCompared,
                }
              : null,
          words: wordsOf(why, contracts),
        },
      ]
    }
  )
}
