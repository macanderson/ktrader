import { buttonVariants } from "@ktrader/ui/components/button"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { cn } from "@ktrader/ui/lib/utils"
import { CompassIcon } from "lucide-react"
import type { Metadata } from "next"
import Link from "next/link"

import { StandAlone } from "@/components/shell/stand-alone"

export const metadata: Metadata = { title: "Not found" }

/** Next sends this along with every page, so it stays plain: no frame, no menu, no live data. */
export default function NotFound() {
  return (
    <StandAlone>
      <h1 className="sr-only">Not found</h1>
      <EmptyState
        size="page"
        icon={<CompassIcon />}
        title="There is no page here"
        description="The address may be old or mistyped."
        action={
          <Link
            href="/"
            className={cn(buttonVariants({ variant: "outline" }), "h-11 px-4")}
          >
            Back to Home
          </Link>
        }
      />
    </StandAlone>
  )
}
