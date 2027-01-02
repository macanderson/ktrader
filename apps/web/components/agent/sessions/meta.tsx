/** What a row and the view of a coding session both say of a session, in the same words. */
import type { CodingPull } from "@ktrader/agent/sessions"
import { newYorkDay } from "@ktrader/core/time"
import { cn } from "@ktrader/ui/lib/utils"
import { CodeXmlIcon, MessageSquareIcon } from "lucide-react"

import {
  costWords,
  type SessionRow,
  type SessionStatus,
  STATUS_WORDS,
} from "@/lib/agent/sessions"

const CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  timeStyle: "short",
})
const DATE = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
})
/** The time of something from today, and the day of anything older. */
export const whenWords = (ts: number, now: number): string =>
  (newYorkDay(ts) === newYorkDay(now) ? CLOCK : DATE).format(ts)

const KINDS = {
  chat: { icon: MessageSquareIcon, words: "Chat" },
  coding: { icon: CodeXmlIcon, words: "Coding" },
}
const STATUS_LOOKS: Partial<Record<SessionStatus, string>> = {
  waiting: "font-medium text-warn",
  failed: "font-medium text-down",
  done: "sr-only",
}

/** The kind, the state unless it is done, and the cost of a coding session. */
export function SessionMeta({
  row: { kind, status, coding },
  children,
}: {
  row: SessionRow
  children?: React.ReactNode
}) {
  const { icon: Icon, words } = KINDS[kind]
  return (
    <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1">
        <Icon aria-hidden="true" className="size-3.5" />
        {words}
      </span>
      <span className={cn(STATUS_LOOKS[status])}>{STATUS_WORDS[status]}</span>
      {coding && (
        <span className="figure">
          {costWords(coding.costUsd, coding.isCostReported)}
        </span>
      )}
      {children}
    </span>
  )
}

const CHECKS: Record<CodingPull["checks"], string> = {
  none: "",
  running: ", checks are running",
  green: ", checks pass",
  red: ", checks failed",
}
const DEPLOYS: Record<CodingPull["deploy"], string> = {
  none: "",
  running: ", deploy is running",
  live: ", live",
  failed: ", deploy failed",
}
/** A pull request in a few words. */
export const pullWords = ({
  number,
  state,
  checks,
  deploy,
}: CodingPull): string =>
  `#${number} ${state}${state === "open" ? CHECKS[checks] : ""}${
    state === "merged" ? DEPLOYS[deploy] : ""
  }`
