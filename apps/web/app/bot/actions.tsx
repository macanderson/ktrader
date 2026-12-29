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

import type { BotCommand, BotReading } from "./api"
import {
  LIMIT_FIELDS,
  type LimitField,
  type LimitKey,
  limitTexts,
  type LimitTexts,
  NO_LIMIT,
  parseLimits,
} from "./limits"
import { choosesSale, isArmed, lostOrders, paperRunOf } from "./reading"
import type { Sent } from "./store"
import {
  actionWords,
  ARM_WAITS,
  askedWords,
  mustArmWait,
  nextArmWords,
  SIDE_WORDS,
} from "./words"

/** Gives a command to the server and says how it went. Never rejects. */
export type SendCommand = (command: BotCommand) => Promise<Sent>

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

/** What a bot can be armed for, and what the dialog opens on. An older bot knows no permission without an end. */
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
  async function send(command: BotCommand): Promise<void> {
    setSending(true)
    setProblem(null)
    const sent = await onCommand(command)
    setSending(false)
    if (sent.ok) onDone(sent)
    else setProblem(sent.text)
  }
  return { isSending, problem, send, forget: () => setProblem(null) }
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

type Action = "arm" | "disarm" | "stop"

/**
 * Arm, disarm and stop now. Each opens a dialog that says what it will do, and
 * only its button there gives the command. Whether a stop also sells is chosen
 * in its dialog, on paper only.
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
  const [open, setOpen] = React.useState<Action | null>(null)
  const [done, setDone] = React.useState<string | null>(null)
  const { spans, first } = spansFor(reading.status)
  const [span, setSpan] = React.useState(first.value)
  const [sells, setSells] = React.useState(false)
  const { isSending, problem, send, forget } = useSend(onCommand, (sent) => {
    setOpen(null)
    setDone(sent.text)
  })
  const { control, status, controlProblem } = reading
  const canDisarm = isArmed(control, now)
  const canSell = choosesSale(reading)
  const nextArm = nextArmWords(reading)
  const armWaits = mustArmWait(reading, now)
  // After the 90-day run there is nothing to arm for until it is ended.
  const paperRun = paperRunOf(reading, now)
  const isRunOver = paperRun !== null && paperRun.state !== "running"
  // Anything that might be on can be told to stop, also when the commands cannot be read.
  const canStop =
    control.enabled ||
    controlProblem === "damaged" ||
    controlProblem === "unreachable" ||
    (status !== null && status.state !== "off")
  const show = (action: Action): void => {
    forget()
    setDone(null)
    setSells(control.flattenOnStop)
    setOpen(action)
  }
  const close = (isOpen: boolean): void => {
    if (!isOpen && !isSending) setOpen(null)
  }
  const picked = spans.find(({ value }) => value === span) ?? first
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2.5">
        {/* An arm without an end cannot last longer. */}
        {!(canDisarm && control.armedUntil === null) && (
          <Button
            disabled={armWaits || isRunOver}
            onClick={() => show("arm")}
            className="touch-target"
          >
            {canDisarm ? "Arm for longer" : "Arm the bot"}
          </Button>
        )}
        {canDisarm && (
          <Button
            variant="outline"
            onClick={() => show("disarm")}
            className="touch-target"
          >
            Disarm
          </Button>
        )}
        {canStop && (
          <Button
            variant="destructive"
            onClick={() => show("stop")}
            className="touch-target"
          >
            Stop now
          </Button>
        )}
      </div>
      <p className="max-w-[62ch] text-ui text-muted-foreground">
        {SIDE_WORDS[reading.side]}
      </p>
      {nextArm !== null && (
        <p className="max-w-[62ch] text-ui text-muted-foreground">{nextArm}</p>
      )}
      {armWaits && (
        <p className="max-w-[62ch] text-ui text-muted-foreground">
          {ARM_WAITS}
        </p>
      )}
      <p
        aria-live="polite"
        className={cn("text-ui font-medium", done === null && "sr-only")}
      >
        {done}
      </p>

      <Dialog open={open === "arm"} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Arm the bot</DialogTitle>
            <Words lines={actionWords("arm", reading, now)} />
          </DialogHeader>
          <SelectField
            label="How long it may trade"
            hint={
              picked.ms === null
                ? "It trades until you disarm it or stop it, or until a limit stops it."
                : "When the time is over it opens nothing new. Arm it again to go on."
            }
            value={span}
            onChange={setSpan}
            choices={spans}
          />
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              disabled={isSending || armWaits}
              onClick={() => void send({ kind: "arm", forMs: picked.ms })}
              className="touch-target"
            >
              {isSending
                ? "Arming"
                : picked.ms === null
                  ? "Arm until I stop it"
                  : `Arm for ${picked.label}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={open === "disarm"} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disarm the bot</DialogTitle>
            <Words lines={actionWords("disarm", reading, now)} />
          </DialogHeader>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              disabled={isSending}
              onClick={() => void send({ kind: "disarm" })}
              className="touch-target"
            >
              {isSending ? "Disarming" : "Disarm the bot"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={open === "stop"} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Stop the bot now</DialogTitle>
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
                  : "Stop the bot now"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/**
 * One line and one button for every order that nobody can find. The bot stays
 * stopped until each of them is cleared, and only the owner can do that.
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
                void send({ kind: "limits", limits: parsed.limits })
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
