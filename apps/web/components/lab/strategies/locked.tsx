import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"

export const StrategiesLocked = () => (
  <EmptyState
    size="page"
    icon={<LockIcon />}
    title="The strategies are the owner's"
    description="They are what the owner's bots trade, which is for the account holder only."
  />
)
