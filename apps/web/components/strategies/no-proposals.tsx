import { groupBy } from "@ktrader/core/group-by"
import { Explain } from "@ktrader/ui/kit/explain"

import { strategyInSentence } from "@/app/bot/words"
import type { StrategiesRead } from "@/app/strategies/load"
import { nameInSentence } from "@/app/strategies/markets"
import type { NoProposal, NoProposalReason } from "@/app/strategies/no-proposal"
import { botOfProposal, type ProposalBot } from "@/app/strategies/proposals"
import { botInSentence } from "@/components/strategy-results/words"

/** A reason in a few words, for a bot whose strategies have more than one. The number of strategies follows. */
const SHORT: Record<NoProposalReason, string> = {
  none_better: "no better version for",
  bot_too_old: "the bot is too old for a better version of",
  too_few_days: "too few shared days for",
  tests_too_old: "tests too old for",
  // For agents alone. The page is read by a person.
  tests_sealed: "tests kept unseen for",
  never_tested: "no daily tests for",
  no_other_version: "nothing to compare for",
  not_in_catalog: "nothing to compare for",
  no_series: "nothing to compare for",
  // These four are about the whole bot, so they never stand beside another one.
  unreadable: "not known for",
  plan_lost: "not known for",
  unknown_rule: "not known for",
  tests_unread: "not known for",
}

/**
 * Never "no better version" while some could not be compared: nobody knows that yet, or ever. An
 * older backend leaves `neverCompared` out (`docs/web-on-aws.md`, "New versions").
 */
function shortOf({ reason, versions }: NoProposal): string {
  if (versions && versions.notCompared > 0)
    return "no better version among those compared so far for"
  return versions && versions.neverCompared > 0
    ? "no better version among those compared for"
    : SHORT[reason]
}

/** "Of 7 strategies: no better version for 2, nothing to compare for 5." */
function sumsOf(reasons: readonly NoProposal[]): string {
  const counts = new Map<string, number>()
  for (const one of reasons)
    counts.set(shortOf(one), (counts.get(shortOf(one)) ?? 0) + 1)
  const sums = [...counts].map(([words, count]) => `${words} ${count}`)
  return `Of ${reasons.length} strategies: ${sums.join(", ")}.`
}

/** "Learned odds 12 on Bitcoin, Ethereum". */
const nameOf = ({ strategy, contracts }: NoProposal): string => {
  const on = contracts.map(nameInSentence).join(", ")
  return `${strategy ?? ""}${on && ` on ${on}`}`
}

/** "Learned odds 12 on Bitcoin; Learned odds 4 on Solana: None of the 13 other versions did clearly better." One for each reason. */
function linesOf(reasons: readonly NoProposal[]): string[] {
  const names = new Map<string, Set<string>>()
  for (const one of reasons)
    names.set(
      one.words,
      (names.get(one.words) ?? new Set<string>()).add(nameOf(one))
    )
  return [...names].map(([words, of]) => `${[...of].join("; ")}: ${words}`)
}

/** What the line of a bot is about: all that it trades, or what has no suggestion while the rest has one. */
function leadOf(
  whose: ProposalBot,
  reasons: readonly NoProposal[],
  isRest: boolean
): string {
  const bot = botInSentence(whose)
  const [first] = reasons
  if (!isRest || !first) return `No suggestion for ${bot}.`
  return reasons.length === 1
    ? `No suggestion for ${strategyInSentence(nameOf(first))}, which ${bot} trades.`
    : `No suggestion for the other strategies of ${bot}.`
}

/**
 * One line for each bot that says why nothing is suggested for its strategies. When they
 * have different reasons, the line counts them, and each strategy stands behind the icon.
 * A reason that asks for something to be done is always in sight. A backend that is some minutes
 * older than the page leaves `noProposals` out (`docs/web-on-aws.md`, "New versions"): no line then.
 */
export function NoProposals({
  noProposals = [],
  proposals,
}: Pick<StrategiesRead, "proposals"> &
  Partial<Pick<StrategiesRead, "noProposals">>) {
  const byBot = groupBy(noProposals, (one) => botOfProposal(one).id)
  const lines = [...byBot].flatMap(([id, reasons]) => {
    const [first] = reasons
    if (!first) return []
    const bot = botOfProposal(first)
    const isRest = proposals.some((one) => botOfProposal(one).id === id)
    const lead = leadOf(bot, reasons, isRest)
    if (reasons.every(({ words }) => words === first.words))
      return [
        {
          bot,
          text: `${lead} ${first.words}`,
          // Which ones "the other strategies" are.
          details: isRest && reasons.length > 1 ? linesOf(reasons) : [],
        },
      ]
    const isToDo = ({ reason }: NoProposal) => reason === "bot_too_old"
    return [
      {
        bot,
        text: [lead, sumsOf(reasons), ...linesOf(reasons.filter(isToDo))].join(
          " "
        ),
        details: linesOf(reasons.filter((one) => !isToDo(one))),
      },
    ]
  })
  if (lines.length === 0) return null
  return (
    <ul
      aria-label="Bots without a suggestion"
      className="grid gap-1.5 text-ui text-soft"
    >
      {lines.map(({ bot, text, details }) => (
        <li key={bot.id} className="max-w-[75ch]">
          {text}
          {details.length > 0 && (
            <>
              {" "}
              <Explain
                about={`why nothing is suggested for ${botInSentence(bot)}`}
                isLong
              >
                {details.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </Explain>
            </>
          )}
        </li>
      ))}
    </ul>
  )
}
