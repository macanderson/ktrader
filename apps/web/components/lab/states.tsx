/** What the tabs of the Lab show while they wait, and to an account that the research is not for. */
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"

export function LabLoading({ what }: { what: string }) {
  return (
    <div role="status" aria-label={`Loading ${what}`} className="grid gap-6">
      <Skeleton className="h-14 rounded-xl" />
      <Skeleton className="h-96 rounded-xl" />
    </div>
  )
}

export const ExperimentsLocked = () => (
  <EmptyState
    size="page"
    icon={<LockIcon />}
    title="The research is the owner's"
    description="It holds results of the owner's strategies, which are for the account holder only."
  />
)
