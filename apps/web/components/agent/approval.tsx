import type { ApprovalCard } from "@ktrader/capabilities/approval"
import {
  BanIcon,
  CircleCheckIcon,
  ClockIcon,
  TriangleAlertIcon,
} from "lucide-react"
import * as React from "react"

/** How a change by an agent stands, in a word and an icon. */
export const CHANGE_STATES = {
  waiting: { icon: ClockIcon, words: "Not done" },
  running: { icon: ClockIcon, words: "Under way" },
  done: { icon: CircleCheckIcon, words: "Done" },
  failed: { icon: TriangleAlertIcon, words: "Not done" },
  declined: { icon: BanIcon, words: "Declined" },
  replaced: { icon: BanIcon, words: "Replaced by a newer change" },
  expired: { icon: ClockIcon, words: "Not done" },
}

/** A change that the agent made, with everything it rests on. */
export function Approval({ approval }: { approval: ApprovalCard }) {
  const { title, summary, details, state, outcome } = approval
  const { icon: Icon, words } = CHANGE_STATES[state]
  const headingId = React.useId()
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-xl border bg-card p-3 sm:p-4"
    >
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        {words}
      </p>
      <h3 id={headingId} className="mt-1.5 font-medium">
        {title}
      </h3>
      <p className="mt-0.5 text-ui">{summary}</p>
      {details.length > 0 && (
        <details className="mt-2 text-ui">
          <summary className="cursor-pointer rounded-md text-xs text-muted-foreground underline decoration-border-strong underline-offset-4 touch-target hover:text-foreground">
            Details
          </summary>
          <dl className="mt-1.5 grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1">
            {details.map(({ label, value }) => (
              <React.Fragment key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-words tabular-nums">{value}</dd>
              </React.Fragment>
            ))}
          </dl>
        </details>
      )}
      {outcome !== null && <p className="mt-2 text-ui">{outcome}</p>}
    </section>
  )
}
