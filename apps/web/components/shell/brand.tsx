import { cn } from "@ktrader/ui/lib/utils"

/** A K made of the stem, one triangle up and one down. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      className={cn("size-7 shrink-0", className)}
    >
      <path d="M6 4h5v24H6z" className="fill-foreground" />
      <path d="M13.500 14.500 20.250 4 27 14.500z" className="fill-up-mark" />
      <path
        d="M13.500 17.500 20.250 28 27 17.500z"
        className="fill-down-mark"
      />
    </svg>
  )
}
