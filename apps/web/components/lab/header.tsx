import { cn } from "@ktrader/ui/lib/utils"
import Link from "next/link"

import { PageHeader } from "@/components/page-header"
import { type LabTab, labTabPath } from "@/lib/lab/address"

const TABS: readonly { tab: LabTab; label: string; explain: string }[] = [
  {
    tab: "experiments",
    label: "Experiments",
    explain:
      "Every experiment that was done to find an edge, with what came of it.",
  },
  {
    tab: "strategies",
    label: "Strategies",
    explain:
      "Every strategy that comes with ktrader, with all of its versions.",
  },
  {
    tab: "odds",
    label: "Odds",
    explain: "How ktrader makes up its mind, and how good that has been.",
  },
]

/** The name of the Lab and its three tabs. `app/(app)/lab/layout.tsx` has it for every page. */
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
      <nav aria-label="Lab" className="mb-6 flex gap-1">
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
