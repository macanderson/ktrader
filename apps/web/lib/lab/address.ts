/** The addresses of the Lab. Those of its experiments and changes come from `experiments/address.ts`. */
import type { Route } from "next"

import { changesPath, experimentsPath } from "./experiments/address"

export type LabTab =
  "results" | "experiments" | "changes" | "strategies" | "odds"

const TABS: readonly LabTab[] = [
  "results",
  "experiments",
  "changes",
  "strategies",
  "odds",
]

/** The page of one experiment or one strategy is under the tab of its list, and `/lab` itself is the results. */
export const labTabAt = (pathname: string): LabTab =>
  TABS.find((tab) => tab === pathname.split("/")[2]) ?? "results"

const withPractice = (path: string, practice: boolean): Route =>
  (practice ? `${path}?practice=` : path) as Route

export const labStrategyPath = (id: string, practice = false): Route =>
  withPractice(`/lab/strategies/${id}`, practice)

/** The odds have no stand-in data for `?practice`, so their address never has it. */
export const labTabPath = (tab: LabTab, practice = false): Route => {
  switch (tab) {
    case "results":
      return withPractice("/lab", practice)
    case "experiments":
      return experimentsPath({}, practice)
    case "changes":
      return changesPath(null, practice)
    case "strategies":
      return withPractice("/lab/strategies", practice)
    case "odds":
      return "/lab/odds"
  }
}
