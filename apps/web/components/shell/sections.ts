import type { LucideIcon } from "lucide-react"
import {
  BookOpenIcon,
  BotIcon,
  FlaskConicalIcon,
  HistoryIcon,
  LayersIcon,
  ListIcon,
  NewspaperIcon,
  WavesIcon,
  ZapIcon,
} from "lucide-react"
import type { Route } from "next"

export interface Section {
  href: Route
  label: string
  icon: LucideIcon
}

/** Every page, in the order of the rail. */
export const SECTIONS: Section[] = [
  { href: "/", label: "Now", icon: ZapIcon },
  { href: "/levels", label: "Levels", icon: LayersIcon },
  { href: "/flow", label: "Flow", icon: WavesIcon },
  { href: "/markets", label: "Markets", icon: ListIcon },
  { href: "/backtest", label: "Backtest", icon: HistoryIcon },
  { href: "/bot", label: "Bot", icon: BotIcon },
  { href: "/news", label: "News", icon: NewspaperIcon },
  { href: "/journal", label: "Journal", icon: BookOpenIcon },
  { href: "/lab", label: "Lab", icon: FlaskConicalIcon },
]

const ON_TABS = new Set(["/", "/levels", "/flow", "/bot"])

/** A phone has room for four of them. The rest sit behind "More". */
export const TAB_SECTIONS = SECTIONS.filter(({ href }) => ON_TABS.has(href))
export const MORE_SECTIONS = SECTIONS.filter(({ href }) => !ON_TABS.has(href))

/** True for the page itself and everything under it. */
export const isCurrent = (href: string, pathname: string): boolean =>
  href === "/"
    ? pathname === "/"
    : pathname === href || pathname.startsWith(`${href}/`)
