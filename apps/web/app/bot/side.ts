/**
 * The two bots of the Bot page: the one that trades real money, which the page
 * opens on, and the one on paper. Each has its own commands, status, books,
 * signal log and history, so what is given to one never reaches the other.
 */
import type { RunMode } from "@ktrader/core"
import type { Viewer } from "@ktrader/db"
import type { Route } from "next"

export type BotSide = "real" | "paper"

/** Somebody, and which of their two bots is meant. Without a side it is the one on paper. */
export type BotOwner = Viewer & { readonly side?: BotSide }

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
 * The bot that a request to the server is about. Real money has to be named: a
 * page that was loaded before there were two bots names none, and means paper.
 */
export const askedSide = (query: URLSearchParams): BotSide =>
  query.get("side") === "real" ? "real" : "paper"

/** The page of a bot. */
export const sidePath = (side: BotSide): Route =>
  (side === "paper" ? "/bot?side=paper" : "/bot") as Route

/** The same for an address of the server, which may have a query already. */
export const withSide = (path: string, side: BotSide): string =>
  `${path}${path.includes("?") ? "&" : "?"}side=${side}`

/** Whose money the runs of a bot traded. The demo exchange plays with money that is not real. */
export const MODES_OF: Record<BotSide, readonly RunMode[]> = {
  real: ["live"],
  paper: ["paper", "demo"],
}
