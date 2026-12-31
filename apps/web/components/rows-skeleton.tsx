import { Skeleton } from "@ktrader/ui/components/skeleton"

/** A heading and some rows, the shape most panels have. */
export function RowsSkeleton({ rows }: { rows: number }) {
  return (
    <div className="grid gap-3">
      <Skeleton className="h-5 w-32" />
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-8" />
      ))}
    </div>
  )
}
