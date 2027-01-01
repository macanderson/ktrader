/** The parts that the three Research pages share: the header, the two parts of the menu and the skeleton. */
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { cn } from "@ktrader/ui/lib/utils"
import { LockIcon } from "lucide-react"
import Link from "next/link"

import { changesPath, experimentsPath } from "@/lib/lab/experiments/address"
import { PageHeader } from "@/components/page-header"

export type ResearchPart = "experiments" | "changes"

/** The page of one experiment is under "Experiments". */
export function ResearchHeader({
  current,
  isPractice,
}: {
  current: ResearchPart
  isPractice: boolean
}) {
  const parts: { part: ResearchPart; label: string; href: string }[] = [
    {
      part: "experiments",
      label: "Experiments",
      href: experimentsPath({}, isPractice),
    },
    { part: "changes", label: "Changes", href: changesPath(null, isPractice) },
  ]
  return (
    <>
      <PageHeader
        title="Research"
        explain="Every experiment that was done to find an edge, and every change that was made to the trading. Agents read the same records."
      />
      <nav aria-label="Research" className="mb-6 flex gap-1">
        {parts.map(({ part, label, href }) => (
          <Link
            key={part}
            href={href as never}
            aria-current={part === current ? "page" : undefined}
            className={cn(
              "inline-flex h-9 items-center rounded-lg px-3 text-ui font-medium text-soft touch-target hover:bg-muted hover:text-foreground",
              part === current && "bg-muted text-foreground"
            )}
          >
            {label}
          </Link>
        ))}
      </nav>
    </>
  )
}

export function ResearchSkeleton({ what }: { what: string }) {
  return (
    <div role="status" aria-label={`Loading ${what}`} className="grid gap-6">
      <Skeleton className="h-14 rounded-xl" />
      <Skeleton className="h-96 rounded-xl" />
    </div>
  )
}

export const ResearchLocked = () => (
  <EmptyState
    size="page"
    icon={<LockIcon />}
    title="The research is the owner's"
    description="It holds results of the owner's strategies, which are for the account holder only."
  />
)
