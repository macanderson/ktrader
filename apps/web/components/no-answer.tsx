import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { HourglassIcon, UnplugIcon } from "lucide-react"

import type { NoReading } from "@/server/pages/ask"

const SAID = {
  silent: {
    icon: <UnplugIcon />,
    title: "ktrader's server does not answer",
    description:
      "Load this page again in a moment. Your bots go on without it.",
  },
  older: {
    icon: <HourglassIcon />,
    title: "This page is newer than ktrader's server",
    description:
      "The server answers, but its version does not have this page yet. It changes by itself, most often within an hour. Load the page again then. Your bots go on without it.",
  },
} satisfies Record<NoReading, unknown>

/** In place of what a page shows, when this frontend has nothing from its backend: see `server/pages/ask.ts`. */
export const NoAnswer = ({ why }: { why: NoReading }) => (
  <EmptyState size="page" {...SAID[why]} />
)
