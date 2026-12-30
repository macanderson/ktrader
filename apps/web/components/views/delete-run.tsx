"use client"

import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import * as React from "react"

import { NotNow, Problem } from "@/app/bot/actions"

export type DeleteRunHandler = (
  runId: string
) => Promise<{ ok: boolean; text: string }>

/** Deletes a whole run on paper after asking once. A part of a run cannot be deleted or changed. */
export function DeleteRun({
  id,
  started,
  onDelete,
}: {
  id: string
  started: string
  onDelete: DeleteRunHandler
}) {
  const [isOpen, setOpen] = React.useState(false)
  const [isBusy, setBusy] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  const remove = async (): Promise<void> => {
    setBusy(true)
    const { ok, text } = await onDelete(id)
    setBusy(false)
    if (ok) setOpen(false)
    else setProblem(text)
  }
  return (
    <>
      <Button
        variant="ghost"
        aria-label={`Delete the run of ${started}`}
        onClick={() => {
          setProblem(null)
          setOpen(true)
        }}
        className="touch-target"
      >
        Delete
      </Button>
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (!isBusy) setOpen(next)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this run?</DialogTitle>
            <DialogDescription>
              The paper run of {started} goes with all its orders, trades and
              profit, and its trades no longer count in any result. You cannot
              get it back.
            </DialogDescription>
          </DialogHeader>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              variant="destructive"
              disabled={isBusy}
              onClick={() => void remove()}
            >
              {isBusy ? "Deleting" : "Delete the run"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
