import { cn } from "@ktrader/ui/lib/utils"
import Link from "next/link"

import { PageHeader } from "@/components/page-header"
import { type LabTab, labTabPath } from "@/lib/lab/address"

const TABS: readonly { tab: LabTab; label: string; explain: string }[] = [
  {
    tab: "results",
    label: "Results",
    explain:
      "What the research has found so far: what held up, what runs now and what came out last.",
  },
  {
    tab: "experiments",
    label: "Experiments",
    explain:
      "Every experiment that was done to find an edge, with what came of it.",
  },
  {
    tab: "search",
    label: "Search",
    explain:
      "The search tries many rules on past days by itself, and sends the few that are left to be judged on new ones.",
  },
  {
    tab: "changes",
    label: "Changes",
    explain:
      "Every change that was made to the trading, with why it was made and what came of it.",
  },
  {
    tab: "strategies",
    label: "Strategies",
    explain:
      "Every strategy that comes with ktrader, with all of its versions.",
  },
  {
    tab: "bench",
    label: "Bench",
    explain:
      "How far each strategy is on its way to real money, on each kind of contract, with its evidence and what it still needs.",
  },
  {
    tab: "gaps",
    label: "Gaps",
    explain:
      "Groups of contracts that together pay at least a fixed amount and could be bought for less. Watched live, and tried on paper only.",
  },
  {
    tab: "odds",
    label: "Odds",
    explain: "How ktrader makes up its mind, and how good that has been.",
  },
]

/** The name of the Lab and its tabs. `app/(app)/lab/layout.tsx` has it for every page. */
export function LabHeader({
  tab,
  isPractice = false,
}: {
  tab: LabTab
  isPractice?: boolean
}) {
  return (
    <>
      <PageHeader
        title="Lab"
        explain={TABS.find((one) => one.tab === tab)?.explain}
      />
      <nav
        aria-label="Lab"
        // The tabs do not fit beside each other on a small phone, so they take more lines.
        className="mb-6 flex flex-wrap gap-1"
      >
        {TABS.map((one) => (
          <Link
            key={one.tab}
            href={labTabPath(one.tab, isPractice)}
            aria-current={one.tab === tab ? "page" : undefined}
            className={cn(
              "inline-flex h-9 items-center rounded-lg px-3 text-ui font-medium text-soft touch-target hover:bg-muted hover:text-foreground",
              one.tab === tab && "bg-muted text-foreground"
            )}
          >
            {one.label}
          </Link>
        ))}
      </nav>
    </>
  )
}
