"use client"

import { Button } from "@ktrader/ui/components/button"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { TriangleAlertIcon } from "lucide-react"
import * as React from "react"

/** What a page shows in its place when it breaks. The frame around it stays. */
export function PageError({
  error,
  retry,
}: {
  error: unknown
  retry: () => void
}) {
  React.useEffect(() => {
    console.error(error)
  }, [error])
  return (
    <>
      <h1 className="sr-only">This page failed</h1>
      <EmptyState
        size="page"
        icon={<TriangleAlertIcon />}
        title="This page failed to load"
        description="Nothing was bought or sold because of it. Trying again often helps."
        action={
          <Button
            variant="outline"
            className="h-11 px-4"
            onClick={() => retry()}
          >
            Try again
          </Button>
        }
      />
    </>
  )
}
