"use client"

import { knowsOpenEnds } from "@ktrader/core"
import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import { SelectField, SwitchField, TextField } from "@ktrader/ui/kit/field"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { tickerName } from "@/lib/records"

import type { BotReading, SentCommand } from "./api"
import {
  LIMIT_FIELDS,
  type LimitField,
  type LimitKey,
  limitTexts,
  type LimitTexts,
  NO_LIMIT,
  parseLimits,
} from "./limits"
import { choosesSale, keepsPaperRun, lostOrders, paperRunOf } from "./reading"
import type { Sent } from "./store"
import {
  actionWords,
  askedWords,
  canStart,
  canStop,
  mustStartWait,
  noBotForReal,
  START_WAITS,
  startStrategyName,
} from "./words"

/** Gives a command to the server and says how it went. Never rejects. */
export type SendCommand = (command: SentCommand) => Promise<Sent>

const HOUR = 3_600_000

interface Span {
  value: string
  label: string
  /** Null lasts until the owner takes it back. */
  ms: number | null
}

const FOUR_HOURS: Span = { value: "4h", label: "4 hours", ms: 4 * HOUR }
const UNTIL_STOPPED: Span = { value: "on", label: "Until I stop it", ms: null }

/** How long a permission can be asked for, next to one without an end. */
const SPANS: readonly Span[] = [
  { value: "1h", label: "1 hour", ms: HOUR },
  FOUR_HOURS,
  { value: "12h", label: "12 hours", ms: 12 * HOUR },
  { value: "1d", label: "1 day", ms: 24 * HOUR },
  { value: "7d", label: "1 week", ms: 7 * 24 * HOUR },
  { value: "31d", label: "31 days", ms: 31 * 24 * HOUR },
]

/** How long a bot can be started for, and what the dialog opens on. An older bot knows no permission without an end. */
const spansFor = (
  status: BotReading["status"]
): { spans: readonly Span[]; first: Span } =>
  knowsOpenEnds(status)
    ? { spans: [UNTIL_STOPPED, ...SPANS], first: UNTIL_STOPPED }
    : { spans: SPANS, first: FOUR_HOURS }

/** What a dialog needs to send one command and to say how it went. */
export function useSend(onCommand: SendCommand, onDone: (sent: Sent) => void) {
  const [isSending, setSending] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  async function send(command: SentCommand): Promise<Sent> {
    setSending(true)
    setProblem(null)
    const sent = await onCommand(command)
    setSending(false)
    if (sent.ok) onDone(sent)
    else setProblem(sent.text)
    return sent
  }
  return { isSending, problem, send, forget: () => setProblem(null) }
}

/**
 * For a form that replaces settings as a whole: names the commands that it was opened on, so
 * that it is refused when somebody else has changed them since. Commands that could not be
 * read have no revision to name.
 */
export function useOpenedOn({ control, controlProblem }: BotReading) {
  const [onRevision, setRevision] = React.useState<number | undefined>()
  return {
    openedOn: { onRevision },
    noteOpened: () => {
      // A bot that was never told anything has revision 0, and its first command changes that.
      const isRead = controlProblem === null || controlProblem === "missing"
      setRevision(isRead ? control.revision : undefined)
    },
  }
}

/** What the action will do, a paragraph each. The first is the dialog's description. */
export function Words({ lines }: { lines: readonly string[] }) {
  const [first, ...rest] = lines
  return (
    <>
      <DialogDescription>{first}</DialogDescription>
      {rest.map((line) => (
        <p key={line} className="text-sm text-muted-foreground">
          {line}
        </p>
      ))}
    </>
  )
}

export function Problem({ problem }: { problem: string | null }) {
  if (problem === null) return null
  return (
    <p role="alert" className="text-sm font-medium text-destructive">
      {problem}
    </p>
  )
}

export function NotNow() {
  return (
    <DialogClose render={<Button variant="outline" className="touch-target" />}>
      Not now
    </DialogClose>
  )
}

/** What a start trades: the strategy that is assigned, or the paper run. */
type Runs = "strategy" | "paper_run"

/**
 * One start and one stop. Each opens a dialog that says what it will do, and only
 * its button there gives the command. A start on paper chooses between the assigned
 * strategy and the paper run. Whether a stop also sells is chosen in its dialog, on
 * paper only.
 */
export function BotActions({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  const [open, setOpen] = React.useState<"start" | "stop" | null>(null)
  const [done, setDone] = React.useState<string | null>(null)
  const { spans, first } = spansFor(reading.status)
  const [span, setSpan] = React.useState(first.value)
  const [runs, setRuns] = React.useState<Runs>("strategy")
  const [sells, setSells] = React.useState(false)
  const { isSending, problem, send, forget } = useSend(onCommand, (sent) => {
    setOpen(null)
    setDone(sent.text)
  })
  const { control } = reading
  const canSell = choosesSale(reading)
  const startWaits = mustStartWait(reading, now)
  const isStrategy = runs === "strategy"
  const show = (action: "start" | "stop"): void => {
    forget()
    setDone(null)
    setSells(control.flattenOnStop)
    // A paper run that is under way goes on, unless something else is chosen.
    setRuns(paperRunOf(reading) === null ? "strategy" : "paper_run")
    setOpen(action)
  }
  const close = (isOpen: boolean): void => {
    if (!isOpen && !isSending) setOpen(null)
  }
  const picked = spans.find(({ value }) => value === span) ?? first
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2.5">
        {canStart(reading, now) && (
          <Button
            disabled={startWaits}
            onClick={() => show("start")}
            className="touch-target"
          >
            Start the bot
          </Button>
        )}
        {canStop(reading, now) && (
          <Button
            variant="destructive"
            onClick={() => show("stop")}
            className="touch-target"
          >
            Stop the bot
          </Button>
        )}
      </div>
      {startWaits && (
        <p className="max-w-[62ch] text-ui text-muted-foreground">
          {START_WAITS}
        </p>
      )}
      <p
        aria-live="polite"
        className={cn("text-ui font-medium", done === null && "sr-only")}
      >
        {done}
      </p>

      <Dialog open={open === "start"} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Start the bot</DialogTitle>
            <Words
              lines={actionWords(
                isStrategy ? "arm" : "paper_run",
                reading,
                now
              )}
            />
          </DialogHeader>
          {control.mode === "paper" && keepsPaperRun(reading) && (
            <SelectField
              label="What it trades"
              value={runs}
              onChange={(value) =>
                setRuns(value === "paper_run" ? "paper_run" : "strategy")
              }
              choices={[
                { value: "strategy", label: startStrategyName(reading) },
                { value: "paper_run", label: "The paper run" },
              ]}
            />
          )}
          {isStrategy && (
            <SelectField
              label="How long it may trade"
              hint={
                picked.ms === null
                  ? "It trades until you stop it, or until a limit stops it."
                  : "When the time is over it opens nothing new. Start it again to go on."
              }
              value={span}
              onChange={setSpan}
              choices={spans}
            />
          )}
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              disabled={
                isSending ||
                startWaits ||
                (isStrategy && (reading.lost ?? []).length > 0) ||
                noBotForReal(reading, now) !== null
              }
              onClick={() =>
                void send(
                  isStrategy
                    ? { kind: "arm", forMs: picked.ms }
                    : { kind: "paper_run", starts: true }
                )
              }
              className="touch-target"
            >
              {isSending
                ? "Starting"
                : control.mode === "live"
                  ? "Start with real money"
                  : "Start the bot"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={open === "stop"} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Stop the bot</DialogTitle>
            <Words
              lines={actionWords(
                "stop",
                canSell
                  ? {
                      ...reading,
                      control: { ...control, flattenOnStop: sells },
                    }
                  : reading,
                now
              )}
            />
          </DialogHeader>
          {canSell && (
            <SwitchField
              label="Also sell what it holds"
              checked={sells}
              onChange={setSells}
              disabled={isSending}
            />
          )}
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              variant="destructive"
              disabled={isSending}
              onClick={() =>
                void send(canSell ? { kind: "stop", sells } : { kind: "stop" })
              }
              className="touch-target"
            >
              {isSending
                ? "Stopping"
                : canSell && sells
                  ? "Stop and sell"
                  : "Stop the bot"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/**
 * One line and one button for every order that nobody can find. The bot asks the
 * exchange about each of them again and again and goes on once it has the answers.
 * Clearing one is the owner's way to end that wait.
 */
export function ClearOrders({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  const [asked, setAsked] = React.useState<string | null>(null)
  const [done, setDone] = React.useState<string | null>(null)
  const { isSending, problem, send, forget } = useSend(onCommand, (sent) => {
    setAsked(null)
    setDone(sent.text)
  })
  const lost = lostOrders(reading, now)
  return (
    <div
      className={cn("grid gap-3", (lost.length > 0 || done !== null) && "mt-4")}
    >
      {lost.map(({ clientId, ticker }) => (
        <div
          key={clientId}
          className="flex flex-wrap items-center justify-between gap-3"
        >
          <p className="max-w-[62ch] text-ui text-muted-foreground">
            Nobody can say what became of the order on {tickerName(ticker)}. The
            bot does not trade until you clear it.
          </p>
          <Button
            variant="outline"
            onClick={() => {
              forget()
              setDone(null)
              setAsked(clientId)
            }}
            className="touch-target"
          >
            Clear this order
          </Button>
        </div>
      ))}
      <p
        aria-live="polite"
        className={cn("text-ui font-medium", done === null && "sr-only")}
      >
        {done}
      </p>
      <Dialog
        open={asked !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !isSending) setAsked(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Clear a lost order</DialogTitle>
            <Words lines={actionWords("clear", reading, now)} />
          </DialogHeader>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              disabled={isSending}
              onClick={() => {
                if (asked !== null)
                  void send({ kind: "clear", clientId: asked })
              }}
              className="touch-target"
            >
              {isSending ? "Clearing" : "Clear the order"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** The line below a limit, with what the bot's server makes of the one that was asked for. */
function hintOf(reading: BotReading, field: LimitField): string {
  const asked = askedWords(reading, field)
  return asked === null ? field.hint : `${field.hint} ${asked}.`
}

/** The button that opens the limits, and the form behind it. */
export function ChangeLimits({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  const [isOpen, setOpen] = React.useState(false)
  const { openedOn, noteOpened } = useOpenedOn(reading)
  const [texts, setTexts] = React.useState<LimitTexts | null>(null)
  const [isChecked, setChecked] = React.useState(false)
  const [done, setDone] = React.useState<string | null>(null)
  const { isSending, problem, send, forget } = useSend(onCommand, (sent) => {
    setOpen(false)
    setDone(sent.text)
  })
  // The form starts from what was asked for, not from what the bot made of it.
  const typed = texts ?? limitTexts(reading.control.limits)
  const mayBeOff = knowsOpenEnds(reading.status)
  const parsed = parseLimits(typed, mayBeOff)
  const problems: Partial<Record<LimitKey, string>> =
    isChecked && !parsed.ok ? parsed.problems : {}
  return (
    <>
      <div className="flex items-center gap-3">
        <p
          aria-live="polite"
          className={cn(
            "text-ui text-muted-foreground",
            done === null && "sr-only"
          )}
        >
          {done}
        </p>
        <Button
          variant="outline"
          onClick={() => {
            forget()
            setDone(null)
            noteOpened()
            setTexts(null)
            setChecked(false)
            setOpen(true)
          }}
          className="touch-target"
        >
          Change limits
        </Button>
      </div>
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (next || !isSending) setOpen(next)
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Change limits</DialogTitle>
            <Words lines={actionWords("limits", reading, now)} />
          </DialogHeader>
          <form
            id="bot-limits"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              setChecked(true)
              if (parsed.ok)
                void send({
                  kind: "limits",
                  limits: parsed.limits,
                  ...openedOn,
                })
            }}
            className="grid gap-x-4 gap-y-4 sm:grid-cols-2"
          >
            {LIMIT_FIELDS.map((field) => (
              <TextField
                key={field.key}
                label={
                  field.unit === "$"
                    ? `${field.label}, in dollars`
                    : field.unit === "s"
                      ? `${field.label}, in seconds`
                      : field.label
                }
                hint={hintOf(reading, field)}
                error={problems[field.key] ?? null}
                value={typed[field.key]}
                maxLength={16}
                placeholder={mayBeOff ? NO_LIMIT : undefined}
                onChange={(value) => setTexts({ ...typed, [field.key]: value })}
              />
            ))}
          </form>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              type="submit"
              form="bot-limits"
              disabled={isSending}
              className="touch-target"
            >
              {isSending ? "Saving" : "Save the limits"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
