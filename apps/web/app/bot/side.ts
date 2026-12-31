/**
 * Which bot a page or a request is about. Every bot of the list has its own commands,
 * status, books, signal log and history, so what is given to one never reaches another.
 * The two bots from before the list are named after their money: `real` and `paper`.
 */
import type { BotSide, RunMode } from "@ktrader/core"
import type { BotOwner } from "@ktrader/db"
import type { Route } from "next"

import { type Tab, tabAddress } from "./tabs"

export type { BotOwner, BotSide }

export const sideOf = ({ side }: Pick<BotOwner, "side">): BotSide =>
  side ?? "paper"

/** In the order of the switch. */
export const SIDES: readonly { value: BotSide; label: string }[] = [
  { value: "real", label: "Real money" },
  { value: "paper", label: "Paper" },
]

/** The id on the list of the bot that the page shows. Real money, unless its address names another one. */
export const shownBot = ({
  bot,
  side,
}: Readonly<Record<string, unknown>>): string =>
  typeof bot === "string" ? bot : side === "paper" ? "paper" : "real"

/**
 * The id on the list of the bot that a request to the server is about. The page of the
 * two bots from before the list says `side`. Real money has to be named: whoever names
 * nothing means paper.
 */
export const askedBot = (query: URLSearchParams): string =>
  query.get("bot") ?? (query.get("side") === "real" ? "real" : "paper")

/** The page of a bot, with this part of it open. `bot` is its id on the list: `real` and `paper` are the two from before it. */
export const botPath = (bot: string, tab: Tab = "run"): Route =>
  tabAddress(
    "/bot",
    bot === "real" ? "" : bot === "paper" ? "side=paper" : `bot=${bot}`,
    tab
  ) as Route

/** The page of a bot with this run of it shown, in place of the newest. */
export function runPath(bot: string, run: string): Route {
  const path = botPath(bot)
  const query = `run=${encodeURIComponent(run)}`
  return `${path}${path.includes("?") ? "&" : "?"}${query}` as Route
}

/** An address of the server for this bot of the list. The address may have a query already. */
export const withBot = (path: string, bot: string): string =>
  `${path}${path.includes("?") ? "&" : "?"}bot=${bot}`

/** Whose money the runs of a bot traded. The demo exchange plays with money that is not real. */
export const MODES_OF: Record<BotSide, readonly RunMode[]> = {
  real: ["live"],
  paper: ["paper", "demo"],
}
