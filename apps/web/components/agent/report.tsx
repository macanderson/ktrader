import type { ArtifactCard } from "@ktrader/capabilities/artifact"
import { ARTIFACT_KIND_WORDS } from "@ktrader/capabilities/artifact-kind"
import { SheetClose } from "@ktrader/ui/components/sheet"
import { LibraryIcon } from "@ktrader/ui/kit/icons"
import { ChevronRightIcon } from "lucide-react"
import Link from "next/link"

/** A report that the agent made or changed. It leads to the library, where it can be printed. */
export function AgentReport({
  report: { id, version, title, kind, period },
}: {
  report: ArtifactCard
}) {
  return (
    // The drawer lies over the page that this opens.
    <SheetClose
      nativeButton={false}
      // Base UI would call it a button, and it opens a page.
      render={<Link href={`/library/${id}`} role="link" />}
      className="flex min-w-0 items-center gap-3 rounded-xl border bg-card px-3 py-3 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <LibraryIcon aria-hidden="true" className="size-5 shrink-0 text-soft" />
      <span className="min-w-0 flex-1">
        <span className="block font-semibold wrap-break-word">{title}</span>
        <span className="block text-ui text-muted-foreground">
          {[
            ARTIFACT_KIND_WORDS[kind],
            period,
            version > 1 ? `Version ${version}` : null,
          ]
            .filter((one) => one !== null)
            .join(", ")}
        </span>
      </span>
      <span className="sr-only">Open the report</span>
      <ChevronRightIcon
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
    </SheetClose>
  )
}
