import { cva } from "class-variance-authority"

import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@ktrader/ui/components/empty"
import { CroppedMark } from "@ktrader/ui/kit/brand"
import { cn } from "@ktrader/ui/lib/utils"

const emptyState = cva(
  "relative isolate overflow-hidden rounded-xl border border-solid bg-card",
  {
    variants: {
      size: {
        default: "min-h-56 p-6",
        small: "min-h-28 gap-2 p-4",
        page: "min-h-72 p-8 md:min-h-[min(28rem,60dvh)]",
      },
    },
    defaultVariants: { size: "default" },
  }
)

/** Says plainly that there is nothing here yet, and what will put something here. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  size,
  className,
}: {
  icon?: React.ReactNode
  title: string
  description: React.ReactNode
  action?: React.ReactNode
  size?: "default" | "small" | "page"
  className?: string
}) {
  return (
    <Empty className={cn(emptyState({ size }), className)}>
      <CroppedMark className="-top-[60%] -right-[12%] h-[220%] text-muted" />
      <EmptyHeader>
        {icon && (
          <EmptyMedia variant="icon" aria-hidden="true">
            {icon}
          </EmptyMedia>
        )}
        <EmptyTitle
          className={cn(
            "headline font-bold",
            size === "page" ? "text-3xl md:text-4xl" : "text-lg"
          )}
        >
          {title}
        </EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  )
}
