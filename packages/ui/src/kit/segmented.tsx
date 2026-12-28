"use client"

import {
  ToggleGroup,
  ToggleGroupItem,
} from "@ktrader/ui/components/toggle-group"
import { cn } from "@ktrader/ui/lib/utils"

export interface Segment<T extends string> {
  value: T
  label: React.ReactNode
}

/** Pick exactly one of a few. Pressing the current choice again keeps it. */
export function Segmented<T extends string>({
  label,
  segments,
  value,
  onChange,
  className,
}: {
  /** What is being chosen, for screen readers. */
  label: string
  segments: Segment<T>[]
  value: T
  onChange: (value: T) => void
  className?: string
}) {
  return (
    <ToggleGroup
      aria-label={label}
      spacing={0}
      value={[value]}
      onValueChange={(next) => {
        const picked = segments.find(
          (segment) => segment.value !== value && next.includes(segment.value)
        )
        if (picked) onChange(picked.value)
      }}
      className={cn("rounded-[0.625rem] bg-muted p-0.5", className)}
    >
      {segments.map((segment) => (
        <ToggleGroupItem
          key={segment.value}
          value={segment.value}
          className="h-7 flex-auto rounded-lg! px-2.5! text-ui text-muted-foreground touch-target hover:bg-transparent aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs sm:px-3! dark:aria-pressed:bg-raised"
        >
          {segment.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
