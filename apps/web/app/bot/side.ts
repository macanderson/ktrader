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

/** The bot that the page shows. Real money, unless its address names paper. */
export const shownSide = (asked: unknown): BotSide =>
  asked === "paper" ? "paper" : "real"

/**
 * The id on the list of the bot that a request to the server is about. The page of the
 * two bots from before the list says `side`. Real money has to be named: whoever names
 * nothing means paper.
 */
export const askedBot = (query: URLSearchParams): string =>
  query.get("bot") ?? (query.get("side") === "real" ? "real" : "paper")

/** The page of a bot, with this part of it open. */
export const sidePath = (side: BotSide, tab: Tab = "live"): Route =>
  tabAddress("/bot", side === "paper" ? "side=paper" : "", tab) as Route

/** The same for an address of the server, which may have a query already. */
export const withSide = (path: string, side: BotSide): string =>
  `${path}${path.includes("?") ? "&" : "?"}side=${side}`

/** Whose money the runs of a bot traded. The demo exchange plays with money that is not real. */
export const MODES_OF: Record<BotSide, readonly RunMode[]> = {
  real: ["live"],
  paper: ["paper", "demo"],
}
