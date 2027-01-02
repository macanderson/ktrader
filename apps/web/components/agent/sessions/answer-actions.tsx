"use client"

/** What can be done with an answer that is over: copy it, and go on from it in a new conversation. */
import { Button } from "@ktrader/ui/components/button"
import { CheckIcon, CopyIcon, GitBranchIcon } from "lucide-react"
import * as React from "react"

import type { WholeAnswer } from "@/lib/agent/thread"

const COPIED_MS = 2_000

export function AnswerActions({
  answer: { text, after },
  isBranching,
  onBranch,
}: {
  answer: WholeAnswer
  /** A branch is being made, or an answer is being written: another one would break it off. */
  isBranching: boolean
  onBranch: (after: WholeAnswer["after"]) => void
}) {
  const [copied, setCopied] = React.useState<"yes" | "no" | null>(null)
  React.useEffect(() => {
    if (copied === null) return
    const timer = setTimeout(() => setCopied(null), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <div className="-my-1.5 -ml-2 flex items-center gap-2 text-muted-foreground">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Copy this answer"
        title="Copy"
        className="touch-target"
        onClick={() => {
          navigator.clipboard.writeText(text).then(
            () => setCopied("yes"),
            () => setCopied("no")
          )
        }}
      >
        {copied === "yes" ? (
          <CheckIcon aria-hidden="true" />
        ) : (
          <CopyIcon aria-hidden="true" />
        )}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Branch into a new conversation from this answer"
        title="Branch"
        className="touch-target"
        disabled={isBranching}
        onClick={() => onBranch(after)}
      >
        <GitBranchIcon aria-hidden="true" />
      </Button>
      <span role="status" className="text-xs">
        {copied === "yes"
          ? "Copied"
          : copied === "no"
            ? "Your browser did not allow the copy."
            : ""}
      </span>
    </div>
  )
}
