/** The addresses of the Lab. Those of its experiments come from `lib/lab/experiments/address.ts`, with "/lab" as their home. */
import type { Route } from "next"

import { experimentsPath } from "@/lib/lab/experiments/address"

export type LabTab = "experiments" | "strategies" | "odds"

/** The page of one experiment or one strategy is under the tab of its list. */
export const labTabAt = (pathname: string): LabTab =>
  pathname === "/lab/odds"
    ? "odds"
    : pathname === "/lab/strategies" || pathname.startsWith("/lab/strategies/")
      ? "strategies"
      : "experiments"

const withPractice = (path: string, practice: boolean): Route =>
  (practice ? `${path}?practice=` : path) as Route

export const labStrategyPath = (id: string, practice = false): Route =>
  withPractice(`/lab/strategies/${id}`, practice)

/** The odds have no stand-in data for `?practice`, so their address never has it. */
export const labTabPath = (tab: LabTab, practice = false): Route => {
  switch (tab) {
    case "experiments":
      return experimentsPath({}, practice, "/lab")
    case "strategies":
      return withPractice("/lab/strategies", practice)
    case "odds":
      return "/lab/odds"
  }
}
