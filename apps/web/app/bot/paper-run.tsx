"use client"

import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import * as React from "react"

import { NotNow, Problem, type SendCommand, useSend, Words } from "./actions"
import type { BotReading } from "./api"
import { actionWords } from "./words"

/** The button that starts the 90-day run, or ends the one there is, and the dialog that says what that does. */
export function ChangePaperRun({
  reading,
  now,
  isOn,
  onCommand,
}: {
  reading: BotReading
  now: number
  /** Whether the bot's commands hold a run. */
  isOn: boolean
  onCommand: SendCommand
}) {
  const [isOpen, setOpen] = React.useState(false)
  const [done, setDone] = React.useState<string | null>(null)
  const { isSending, problem, send, forget } = useSend(onCommand, (sent) => {
    setOpen(false)
    setDone(sent.text)
  })
  const name = isOn ? "End the 90-day run" : "Start the 90-day run"
  return (
    <div className="grid gap-3">
      <div>
        <Button
          variant="outline"
          onClick={() => {
            forget()
            setDone(null)
            setOpen(true)
          }}
          className="touch-target"
        >
          {name}
        </Button>
      </div>
      <p
        aria-live="polite"
        className={done === null ? "sr-only" : "text-ui font-medium"}
      >
        {done}
      </p>
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (next || !isSending) setOpen(next)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{name}</DialogTitle>
            <Words lines={actionWords("paper_run", reading, now)} />
          </DialogHeader>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              variant={isOn ? "destructive" : "default"}
              disabled={isSending}
              onClick={() => void send({ kind: "paper_run", starts: !isOn })}
              className="touch-target"
            >
              {isSending ? (isOn ? "Ending" : "Starting") : name}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
