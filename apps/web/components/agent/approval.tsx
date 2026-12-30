"use client"

import type { ApprovalCard } from "@ktrader/capabilities/approval"
import { Button } from "@ktrader/ui/components/button"
import { countdown } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import {
  BanIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  ClockIcon,
  TriangleAlertIcon,
} from "lucide-react"
import * as React from "react"

import { useClock } from "@/components/live-provider"

const STATES = {
  waiting: { icon: CircleHelpIcon, words: "Waits for your answer" },
  running: { icon: ClockIcon, words: "Under way" },
  done: { icon: CircleCheckIcon, words: "Done" },
  failed: { icon: TriangleAlertIcon, words: "Not done" },
  declined: { icon: BanIcon, words: "Declined" },
  replaced: { icon: BanIcon, words: "Replaced by a newer request" },
  expired: { icon: ClockIcon, words: "Not answered in time" },
}
const VIA = {
  app: null,
  mcp: "by another agent, over MCP",
  cli: "from the command line",
  http: "by another program",
}

/** A change that the owner is asked to say yes to, or that the agent made, with everything it rests on. */
export function Approval({
  approval,
  onAnswer,
}: {
  approval: ApprovalCard
  /** Comes back when the server has answered. */
  onAnswer: (id: string, approves: boolean) => Promise<void>
}) {
  const now = useClock()
  const [isSending, setSending] = React.useState(false)
  const { id, title, summary, details, via, byAgent, endsTs, outcome } =
    approval
  const state =
    approval.state === "waiting" && now !== null && now >= endsTs
      ? "expired"
      : approval.state
  const waits = state === "waiting"
  const { icon: Icon, words } = STATES[state]
  const headingId = React.useId()

  const answer = (approves: boolean) => {
    setSending(true)
    void onAnswer(id, approves).finally(() => setSending(false))
  }
  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        "rounded-xl border bg-card p-3 sm:p-4",
        waits && "border-foreground"
      )}
    >
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="flex-1">{words}</span>
        {waits && now !== null && (
          <span className="figure">{countdown(endsTs - now)} left</span>
        )}
      </p>
      <h3 id={headingId} className="mt-1.5 font-medium">
        {title}
      </h3>
      <p className="mt-0.5 text-ui">{summary}</p>
      {VIA[via] !== null && (
        <p className="mt-0.5 text-xs text-muted-foreground">
          {byAgent ? "Changed" : "Asked"} {VIA[via]}.
        </p>
      )}
      {details.length > 0 && (
        <details open={waits} className="mt-2 text-ui">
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
      {waits && (
        <div className="mt-3 flex gap-2">
          <Button
            className="flex-1 pointer-coarse:h-11"
            disabled={isSending}
            onClick={() => answer(true)}
          >
            Approve
          </Button>
          <Button
            variant="outline"
            className="flex-1 pointer-coarse:h-11"
            disabled={isSending}
            onClick={() => answer(false)}
          >
            Decline
          </Button>
        </div>
      )}
    </section>
  )
}
