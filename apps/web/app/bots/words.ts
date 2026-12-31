/** The words about the list of bots: how each one is, and what was asked of the list. */
import { accountName } from "@ktrader/core"
import type { BotList } from "@ktrader/core/bots/list"

import type { BotReading } from "../bot/api"
import { headline } from "../bot/words"

import { marketName, nameInSentence } from "../strategies/markets"
import type { BotListChange, BotWord } from "./api"

/** The state words of the bot's own page, with the first line of what is wrong. */
export function botWord(reading: BotReading, now: number): BotWord {
  const { status, statusUnreachable, permission, controlProblem } = reading
  if (controlProblem === "damaged" || controlProblem === "unreachable")
    return {
      word: "Not known",
      dot: "down",
      trouble: true,
      line: "What this bot was told cannot be read right now.",
    }
  if (status === null) {
    if (statusUnreachable)
      return {
        word: "Not known",
        dot: "down",
        trouble: true,
        line: "File storage did not answer. Try again in a moment.",
      }
    return permission.ok
      ? { word: "Starting", dot: "connecting", trouble: false, line: null }
      : { word: "Off", dot: "connecting", trouble: false, line: null }
  }
  const { word, dot, trouble, lines } = headline({ ...reading, status }, now)
  return { word, dot, trouble, line: trouble ? (lines[0] ?? null) : null }
}

/** A share of the capital: "40%", or "33.33%". */
export const shareWords = (share: number): string => `${share / 100}%`

/** What was asked for, as a sentence for the log. The names are those of before. */
export function changeWords(change: BotListChange, bots: BotList): string {
  const nameOf = (id: string): string =>
    bots.find((bot) => bot.id === id)?.name ?? id
  switch (change.kind) {
    case "create":
      return change.side === "paper"
        ? `Make the paper bot ${change.name}${change.starts ? " and start it" : ""}.`
        : `Make ${change.name}, a bot with real money for ${nameInSentence(marketName(change.series ?? ""))} with ${shareWords(change.share ?? 0)} of the capital${change.subaccount === undefined ? "" : ` in ${accountName(change.subaccount)}`}${change.starts ? ", and start it" : ""}.`
    case "rename":
      return `Call ${nameOf(change.bot)} ${change.name}.`
    case "shares":
      return `Share out the capital: ${Object.entries(change.shares)
        .map(([id, share]) => `${nameOf(id)} ${shareWords(share)}`)
        .join(", ")}.`
    case "put_away":
      return `Stop ${nameOf(change.bot)} and put it away.`
  }
}
