import { ChevronRightIcon } from "lucide-react"
import type { Route } from "next"
import Link from "next/link"

/** "There is more about this on another page", at the end of a heading. */
export function MoreLink({
  href,
  onClick,
  children,
}: {
  href: Route
  onClick?: () => void
  children: string
}) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className="-mr-1 inline-flex min-h-6 items-center gap-0.5 rounded-md px-1 text-ui font-medium text-soft touch-target hover:text-foreground"
    >
      {children}
      <ChevronRightIcon aria-hidden="true" className="size-4" />
    </Link>
  )
}
