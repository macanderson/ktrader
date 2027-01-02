/** The addresses of the Lab. Those of its experiments and changes come from `experiments/address.ts`. */
import type { Route } from "next"

import {
  changesPath,
  experimentsPath,
  type Params,
} from "./experiments/address"

export type LabTab =
  | "results"
  | "experiments"
  | "search"
  | "changes"
  | "strategies"
  | "bench"
  | "gaps"
  | "odds"

const TABS: readonly LabTab[] = [
  "results",
  "experiments",
  "search",
  "changes",
  "strategies",
  "bench",
  "gaps",
  "odds",
]

/** The page of one experiment or one strategy is under the tab of its list, and `/lab` itself is the results. */
export const labTabAt = (pathname: string): LabTab =>
  TABS.find((tab) => tab === pathname.split("/")[2]) ?? "results"

const withPractice = (path: string, practice: boolean): Route =>
  (practice ? `${path}?practice=` : path) as Route

/** Every result that held up and is not used yet, in the order of its evidence. */
export const unusedPath = (practice = false): Route =>
  `/lab?show=unused${practice ? "&practice=" : ""}` as Route

export const isUnusedAsked = ({ show }: Params): boolean => show === "unused"

export const labStrategyPath = (id: string, practice = false): Route =>
  withPractice(`/lab/strategies/${id}`, practice)

/** The odds have no stand-in data for `?practice`, so their address never has it. */
export const labTabPath = (tab: LabTab, practice = false): Route => {
  switch (tab) {
    case "results":
      return withPractice("/lab", practice)
    case "experiments":
      return experimentsPath({}, practice)
    case "search":
      return withPractice("/lab/search", practice)
    case "changes":
      return changesPath(null, practice)
    case "strategies":
      return withPractice("/lab/strategies", practice)
    case "bench":
      return withPractice("/lab/bench", practice)
    case "gaps":
      return withPractice("/lab/gaps", practice)
    case "odds":
      return "/lab/odds"
  }
}
