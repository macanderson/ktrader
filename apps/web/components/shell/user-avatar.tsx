import { cn } from "@ktrader/ui/lib/utils"
import { ZapIcon } from "lucide-react"

/**
 * A white lightning bolt on black, in both themes: it stands for the person, so
 * it does not follow the colours of the page. The thin ring keeps its edge
 * visible on a dark page. The name always stands beside it or in its label.
 */
export function UserAvatar({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-full bg-black text-white ring-1 ring-white/20",
        className
      )}
    >
      <ZapIcon className="size-[55%] fill-current" />
    </span>
  )
}
