/** Why there are no live prices, in words. Every page and the bar at the top use the same ones. */
import type { Problem } from "./store"

export const PROBLEM_WORDS: Record<Problem, { title: string; detail: string }> =
  {
    unsupported: {
      title: "Live prices cannot run in this browser",
      detail: "Open ktrader in a newer browser.",
    },
    broken: {
      title: "Live prices stopped working",
      detail:
        "ktrader keeps trying to start them again. Load the page again if this stays.",
    },
  }

/** The title of a page that has no live prices to show. */
export const offTitle = (problem: Problem | null): string =>
  PROBLEM_WORDS[problem ?? "broken"].title
