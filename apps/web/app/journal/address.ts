/**
 * The Journal page's address: which predictions it lists, of which contracts, and from where on.
 * For the server, which reads it, and for the browser, which writes it.
 */
import {
  choiceOf,
  type ContractChoice,
  EVERY_CONTRACT,
  searchWith,
} from "@ktrader/kalshi/contract-choice"
import type { Route } from "next"

/** Which predictions the list shows: one for each contract, the calls, or all that the database has. */
export const SHOWS = ["scored", "calls", "all"] as const
export type Show = (typeof SHOWS)[number]

export interface JournalRequest {
  show: Show
  /** `older` of the page before. Null for the newest predictions. */
  before: string | null
  /** How many rows a page of the permanent journal has. Left out, as many as the Journal page shows. */
  most?: number
  /** The contracts that the list and every score are about. */
  choice: ContractChoice
}

/** Turns the page's address into a request. Anything unknown means the default. */
export function journalRequest(
  params: Readonly<Record<string, string | string[] | undefined>>
): JournalRequest {
  const one = (name: string): string | null => {
    const value = params[name]
    return typeof value === "string" && value !== "" ? value : null
  }
  return {
    show: SHOWS.find((show) => show === one("show")) ?? "scored",
    before: one("before"),
    choice: choiceOf(params),
  }
}

/** Where the list of one kind of prediction is. Older pages hang on `before`. */
export function journalPath(
  show: Show,
  before: string | null = null,
  choice: ContractChoice = EVERY_CONTRACT
): Route {
  const query = searchWith(
    new URLSearchParams({
      ...(show !== "scored" && { show }),
      ...(before !== null && { before }),
    }),
    choice
  ).toString()
  return (query ? `/journal?${query}` : "/journal") as Route
}
