"use client"

import { ChevronDownIcon } from "lucide-react"
import type * as React from "react"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"

/** Something that few need, behind its name. */
export function Folded({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <Collapsible className="min-w-0">
      <CollapsibleTrigger className="group inline-flex min-h-6 items-center gap-1 rounded-md text-ui font-medium text-soft touch-target hover:text-foreground">
        {title}
        <ChevronDownIcon
          aria-hidden="true"
          className="size-4 transition-transform group-data-panel-open:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-3">{children}</CollapsibleContent>
    </Collapsible>
  )
}
