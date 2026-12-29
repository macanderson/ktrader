"use client"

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
import { SelectField, TextField } from "@ktrader/ui/kit/field"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { tickerName } from "@/lib/records"

import type { BotCommand, BotReading } from "./api"
import {
  LIMIT_FIELDS,
  type LimitField,
  type LimitKey,
  limitText,
  limitTexts,
  type LimitTexts,
  parseLimit,
  parseLimits,
  SIZE_FIELD,
} from "./limits"
import { lostOrders } from "./reading"
import type { Sent } from "./store"
import {
  actionWords,
  ARM_WAITS,
  askedWords,
  mustArmWait,
  NO_REAL_MONEY,
  sizeProblem,
} from "./words"

/** Gives a command to the server and says how it went. Never rejects. */
export type SendCommand = (command: BotCommand) => Promise<Sent>

const HOUR = 3_600_000

/** How long a permission can be asked for. All of them fit paper money and the demo exchange. */
const SPANS = [
  { value: "1h", label: "1 hour", ms: HOUR },
  { value: "4h", label: "4 hours", ms: 4 * HOUR },
  { value: "12h", label: "12 hours", ms: 12 * HOUR },
  { value: "1d", label: "1 day", ms: 24 * HOUR },
  { value: "7d", label: "1 week", ms: 7 * 24 * HOUR },
] as const
type SpanName = (typeof SPANS)[number]["value"]

/** What a dialog needs to send one command and to say how it went. */
function useSend(onCommand: SendCommand, onDone: (sent: Sent) => void) {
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
function Words({ lines }: { lines: readonly string[] }) {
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

function Problem({ problem }: { problem: string | null }) {
  if (problem === null) return null
  return (
    <p role="alert" className="text-sm font-medium text-destructive">
      {problem}
    </p>
  )
}

function NotNow() {
  return (
    <DialogClose render={<Button variant="outline" className="touch-target" />}>
      Not now
    </DialogClose>
  )
}

type Action = "arm" | "disarm" | "stop"

/**
 * Arm, disarm and stop now. Each opens a dialog that says what it will do, and
 * only its button there gives the command. Real money has no button: this
 * version of the bot does not trade it.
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
  const [span, setSpan] = React.useState<SpanName>("4h")
  const { isSending, problem, send, forget } = useSend(onCommand, (sent) => {
    setOpen(null)
    setDone(sent.text)
  })
  const { control, status, controlProblem } = reading
  const isLive = control.mode === "live"
  const isArmed = control.enabled && control.armedUntil > now
  const armWaits = !isLive && mustArmWait(reading, now)
  // Anything that might be on can be told to stop, also when the commands cannot be read.
  const canStop =
    control.enabled ||
    controlProblem === "damaged" ||
    controlProblem === "unreachable" ||
    (status !== null && status.state !== "off")
  const show = (action: Action): void => {
    forget()
    setDone(null)
    setOpen(action)
  }
  const close = (isOpen: boolean): void => {
    if (!isOpen && !isSending) setOpen(null)
  }
  const picked = SPANS.find(({ value }) => value === span) ?? SPANS[1]
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2.5">
        {!isLive && (
          <Button
            disabled={armWaits}
            onClick={() => show("arm")}
            className="touch-target"
          >
            {isArmed ? "Arm for longer" : "Arm the bot"}
          </Button>
        )}
        {isArmed && (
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
        {NO_REAL_MONEY}
        {isLive && " So there is nothing to arm here."}
      </p>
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
            hint="When the time is over it opens nothing new. Arm it again to go on."
            value={span}
            onChange={setSpan}
            choices={SPANS}
          />
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              disabled={isSending || armWaits}
              onClick={() => void send({ kind: "arm", forMs: picked.ms })}
              className="touch-target"
            >
              {isSending ? "Arming" : `Arm for ${picked.label}`}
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
            <Words lines={actionWords("stop", reading, now)} />
          </DialogHeader>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              variant="destructive"
              disabled={isSending}
              onClick={() => void send({ kind: "stop" })}
              className="touch-target"
            >
              {isSending ? "Stopping" : "Stop the bot now"}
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

/** What is wrong with a typed order size, or the size. */
function readSize(
  reading: BotReading,
  size: number,
  typed: string
): { value: number } | { problem: string } {
  const parsed = parseLimit(SIZE_FIELD, typed)
  if ("problem" in parsed) return parsed
  if (parsed.value === size) return { problem: "This is the size already." }
  const problem = sizeProblem(reading, parsed.value)
  return problem === null ? parsed : { problem }
}

/** The button that opens the order size, and the form behind it. `size` is what the plan has now. */
export function ChangeSize({
  reading,
  size,
  now,
  onCommand,
}: {
  reading: BotReading
  size: number
  now: number
  onCommand: SendCommand
}) {
  const [isOpen, setOpen] = React.useState(false)
  const [text, setText] = React.useState("")
  const [isChecked, setChecked] = React.useState(false)
  const [done, setDone] = React.useState<string | null>(null)
  const { isSending, problem, send, forget } = useSend(onCommand, (sent) => {
    setOpen(false)
    setDone(sent.text)
  })
  const parsed = readSize(reading, size, text)
  return (
    <div className="grid justify-items-start gap-3">
      <Button
        variant="outline"
        onClick={() => {
          forget()
          setDone(null)
          setText(limitText(SIZE_FIELD, size))
          setChecked(false)
          setOpen(true)
        }}
        className="touch-target"
      >
        Change order size
      </Button>
      <p
        aria-live="polite"
        className={cn("text-ui font-medium", done === null && "sr-only")}
      >
        {done}
      </p>
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (next || !isSending) setOpen(next)
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Change order size</DialogTitle>
            <Words lines={actionWords("size", reading, now)} />
          </DialogHeader>
          <form
            id="bot-size"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              setChecked(true)
              if ("value" in parsed)
                void send({ kind: "size", contracts: parsed.value })
            }}
          >
            <TextField
              label={SIZE_FIELD.label}
              hint={SIZE_FIELD.hint}
              error={isChecked && "problem" in parsed ? parsed.problem : null}
              value={text}
              maxLength={16}
              onChange={setText}
            />
          </form>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              type="submit"
              form="bot-size"
              disabled={isSending}
              className="touch-target"
            >
              {isSending ? "Saving" : "Save the order size"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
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
  const parsed = parseLimits(typed)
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
