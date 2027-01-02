import {
  BacktestIcon,
  BotIcon,
  FlowIcon,
  HomeIcon,
  type Icon,
  JournalIcon,
  LabIcon,
  LibraryIcon,
  MarketsIcon,
  NewsIcon,
  ReportsIcon,
  ShepherdIcon,
  StrategiesIcon,
} from "@ktrader/ui/kit/icons"
import type { Route } from "next"

export interface Section {
  href: Route
  label: string
  icon: Icon
}

/** Every page, in the order of the rail. */
export const SECTIONS: Section[] = [
  { href: "/", label: "Home", icon: HomeIcon },
  { href: "/markets", label: "Markets", icon: MarketsIcon },
  { href: "/bots", label: "Bots", icon: BotIcon },
  { href: "/strategies", label: "Strategies", icon: StrategiesIcon },
  { href: "/backtest", label: "Backtest", icon: BacktestIcon },
  { href: "/reports", label: "Reports", icon: ReportsIcon },
  { href: "/library", label: "Library", icon: LibraryIcon },
  { href: "/journal", label: "Journal", icon: JournalIcon },
  { href: "/shepherd", label: "Shepherd", icon: ShepherdIcon },
  { href: "/flow", label: "Flow", icon: FlowIcon },
  { href: "/news", label: "News", icon: NewsIcon },
  { href: "/lab", label: "Lab", icon: LabIcon },
]

const ON_TABS = new Set(["/", "/markets", "/bots", "/strategies"])

/** A phone has room for four of them. The rest sit behind "More". */
export const TAB_SECTIONS = SECTIONS.filter(({ href }) => ON_TABS.has(href))
export const MORE_SECTIONS = SECTIONS.filter(({ href }) => !ON_TABS.has(href))

/** True for the page itself and everything under it. The page of one bot, `/bot`, counts as under `/bots`. */
export const isCurrent = (href: string, pathname: string): boolean =>
  href === "/"
    ? pathname === "/"
    : pathname === href ||
      pathname.startsWith(`${href}/`) ||
      (href === "/bots" && isCurrent("/bot", pathname))
