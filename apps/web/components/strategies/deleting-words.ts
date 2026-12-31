/** What the page says after strategies were deleted. Pure: `deleting.tsx` shows it. */
import { type BotSide, SIDES } from "@/app/bot/side"
import type { StrategyRow } from "@/app/strategies/load"
import { BOT_NAMES } from "@/components/strategy-results/words"

/**
 * Deleting changes no bot, and the page says so where a bot has the strategy: "The paper
 * bot keeps it". Null when none has.
 */
export function keepsWords(
  bots: readonly BotSide[],
  strategies = 1
): string | null {
  const names = SIDES.flatMap(({ value }) =>
    bots.includes(value) ? [`the ${BOT_NAMES[value]}`] : []
  )
  if (names.length === 0) return null
  const isOne = names.length === 1
  const what =
    strategies === 1 ? "it" : isOne ? "what it trades" : "what they trade"
  return `${names.join(" and ").replace("the", "The")} ${isOne ? "keeps" : "keep"} ${what}`
}

export function deletedWords(
  rows: readonly Pick<StrategyRow, "title" | "assigned" | "trading">[]
): string {
  const bots = SIDES.map(({ value }) => value).filter((side) =>
    rows.some(
      ({ assigned, trading }) =>
        assigned.includes(side) || trading.includes(side)
    )
  )
  return [
    `Deleted ${rows.length === 1 ? rows[0]?.title : `${rows.length} strategies`}`,
    keepsWords(bots, rows.length),
  ]
    .filter((words) => words !== null)
    .map((words) => `${words}.`)
    .join(" ")
}
