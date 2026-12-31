import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { UnplugIcon } from "lucide-react"

/** In place of what a page shows, when the backend of this frontend does not answer: see `server/pages/ask.ts`. */
export function NoAnswer() {
  return (
    <EmptyState
      size="page"
      icon={<UnplugIcon />}
      title="ktrader's server does not answer"
      description="Load this page again in a moment. Your bots go on without it."
    />
  )
}
