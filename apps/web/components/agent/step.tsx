"use client"

/** What the agent did on the way to its answer: one line each, and everything about it once opened. */
import { Button } from "@ktrader/ui/components/button"
import { LoadingSteps } from "@ktrader/ui/kit/brand"
import { delay } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import {
  CheckIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  TriangleAlertIcon,
} from "lucide-react"
import * as React from "react"

import { Markdown } from "@/components/agent/markdown"
import { Value } from "@/components/agent/value"
import type { ToolStep } from "@/lib/agent/conversation"
import { hideSecrets } from "@/lib/agent/hide-secrets"
import { parsed, shortened, summaryOf } from "@/lib/agent/step-words"

type State = ToolStep["state"]
const STATE_WORDS = {
  started: "Running",
  done: "Done",
  failed: "Failed",
  unknown: "Outcome unknown",
}
const STATE_ICONS = {
  done: CheckIcon,
  failed: TriangleAlertIcon,
  unknown: CircleHelpIcon,
}

function StateIcon({ state }: { state: State }) {
  if (state === "started") return <LoadingSteps className="w-3.5" />
  const Icon = STATE_ICONS[state]
  return (
    <Icon
      aria-hidden="true"
      className={cn("size-3.5 shrink-0", state === "failed" && "text-warn")}
    />
  )
}

function Step({
  title,
  summary,
  state,
  ms,
  problem,
  children,
}: {
  title: string
  summary: string
  state: State
  ms?: number
  /** What the owner has to know of a change. It stays in sight. */
  problem?: string
  /** Null when nothing more is known, as in a conversation from before steps could be opened. */
  children: (() => React.ReactNode) | null
}) {
  const [isOpen, setOpen] = React.useState(false)
  const id = React.useId()
  const line = (
    <>
      <StateIcon state={state} />
      <span className="max-w-[70%] shrink-0 truncate font-medium text-soft">
        {title}
      </span>
      <span className="min-w-0 flex-1 truncate">{summary}</span>
      <span
        className={cn(
          state === "failed" && "text-warn",
          state === "unknown" && "shrink-0 font-medium text-foreground",
          (state === "started" || state === "done") && "sr-only"
        )}
      >
        {STATE_WORDS[state]}
      </span>
      {ms !== undefined && <span className="shrink-0 figure">{delay(ms)}</span>}
    </>
  )
  const row =
    "flex min-h-7 w-full min-w-0 items-center gap-1.5 px-2 text-left text-xs text-muted-foreground"
  return (
    <div
      className={cn(
        "-my-1 min-w-0 rounded-lg",
        isOpen && "border bg-card",
        problem !== undefined && "my-0 bg-warn-wash"
      )}
    >
      {children ? (
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={isOpen ? id : undefined}
          className={cn(
            row,
            "rounded-lg touch-target hover:bg-muted hover:text-foreground"
          )}
          onClick={() => setOpen(!isOpen)}
        >
          {line}
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
              isOpen && "rotate-90"
            )}
          />
        </button>
      ) : (
        <p className={row}>{line}</p>
      )}
      {problem !== undefined && (
        <p className="px-2 pb-2 text-ui break-words text-foreground">
          {problem}
        </p>
      )}
      {isOpen && children && (
        <div
          id={id}
          className="flex flex-col gap-3 border-t bg-card px-3 py-2.5 text-xs text-foreground last:rounded-b-lg"
        >
          {children()}
        </div>
      )}
    </div>
  )
}

function CopyButton({ text }: { text: string }) {
  const [words, setWords] = React.useState("Copy")
  return (
    <Button
      variant="ghost"
      size="xs"
      className="touch-target"
      onClick={() => {
        // There is no clipboard on a page without HTTPS.
        Promise.resolve()
          .then(() => navigator.clipboard.writeText(text))
          .then(
            () => setWords("Copied"),
            () => setWords("Could not copy")
          )
      }}
    >
      <span aria-live="polite">{words}</span>
    </Button>
  )
}

/** One side of a call, as rows or as it was sent. */
function Side({
  name,
  json,
  isCut = false,
}: {
  name: string
  json: string
  isCut?: boolean
}) {
  const [isRaw, setRaw] = React.useState(false)
  const value = React.useMemo(() => parsed(json), [json])
  const raw = React.useMemo(
    () => (value === undefined ? json : JSON.stringify(value, null, 2)),
    [json, value]
  )
  return (
    <section aria-label={name} className="min-w-0 space-y-1.5">
      <div className="flex items-center gap-1">
        <p className="mr-auto eyebrow text-muted-foreground">{name}</p>
        <Button
          variant="ghost"
          size="xs"
          aria-pressed={isRaw}
          className="touch-target aria-pressed:bg-muted"
          onClick={() => setRaw(!isRaw)}
        >
          Raw JSON
        </Button>
        <CopyButton text={raw} />
      </div>
      {isRaw ? (
        <pre
          tabIndex={0}
          role="group"
          aria-label={`${name} as raw JSON`}
          className="max-h-80 overflow-auto rounded-md bg-muted p-2 font-mono text-2xs"
        >
          {raw}
        </pre>
      ) : (
        <Value value={value === undefined ? json : value} />
      )}
      {isCut && (
        <p className="text-muted-foreground">
          This was too long to send in full. Long lists and texts end early
          here.
        </p>
      )}
    </section>
  )
}

/** Why a change was not made or may not have been, or undefined for every other step. */
function problemOf({ state, isChange, output }: ToolStep): string | undefined {
  if ((state !== "failed" && state !== "unknown") || !isChange) return undefined
  const said = parsed(output)
  // A notice says it when the server died: `closeCalls` in `server/agent/run.ts`.
  if (state === "unknown" && output === undefined) return undefined
  return typeof said === "string" && said !== ""
    ? shortened(said, 400)
    : "The conversation stopped before the answer came. Look whether this change was made before you ask again."
}

export function ToolCall({ step }: { step: ToolStep }) {
  const { title, state, input, output, isCut, ms } = step
  const hasMore = input !== undefined || output !== undefined
  return (
    <Step
      title={title}
      summary={summaryOf(input)}
      state={state}
      ms={ms}
      problem={problemOf(step)}
    >
      {hasMore
        ? () => (
            <>
              {input !== undefined && <Side name="Input" json={input} />}
              {output !== undefined && (
                <Side name="Output" json={output} isCut={isCut} />
              )}
            </>
          )
        : null}
    </Step>
  )
}

export function ThinkingStep({
  text,
  isRunning,
}: {
  text: string
  isRunning: boolean
}) {
  const clean = hideSecrets(text)
  return (
    <Step
      title={isRunning ? "Thinking" : "Thought"}
      summary={shortened(clean.replace(/[*_`#]+/g, "").trim(), 120)}
      state={isRunning ? "started" : "done"}
    >
      {() => (
        <div
          className="max-h-80 overflow-y-auto"
          tabIndex={0}
          role="group"
          aria-label="What it thought"
        >
          <Markdown text={text} isRunning={isRunning} />
        </div>
      )}
    </Step>
  )
}
