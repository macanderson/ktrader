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
import { TextField } from "@ktrader/ui/kit/field"
import * as React from "react"

import { NotNow, Problem } from "@/app/bot/actions"
import { askServer } from "@/app/bot/client"
import {
  LIBRARY_URL,
  type LibraryChange,
  type ReportRow,
} from "@/app/library/api"
import { ownerFetch } from "@/lib/owner/leave"

/** Sends one change and keeps what went wrong with it. */
function useChange(onDone: () => void) {
  const [isBusy, setBusy] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  const send = async (change: LibraryChange): Promise<void> => {
    setBusy(true)
    setProblem(null)
    const reply = await askServer<string>(ownerFetch, LIBRARY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    })
    setBusy(false)
    if (reply.ok) onDone()
    else
      setProblem(
        reply.refusal === "offline"
          ? "ktrader's server did not answer. Check your connection and try again."
          : reply.refusal.error
      )
  }
  return { isBusy, problem, send }
}

interface Props {
  report: Pick<ReportRow, "id" | "title" | "versions">
  onClose: () => void
  onDone: () => void
}

/** Mounted while it is open. */
export function RenameReport({
  report: { id, title },
  onClose,
  onDone,
}: Props) {
  const [name, setName] = React.useState(title)
  const { isBusy, problem, send } = useChange(onDone)
  const isNew = name.trim() !== "" && name.trim() !== title
  return (
    <Dialog open onOpenChange={(next) => !next && !isBusy && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (isNew) void send({ do: "rename", id, title: name.trim() })
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename this report</DialogTitle>
          </DialogHeader>
          <TextField
            label="Name"
            value={name}
            maxLength={120}
            onChange={setName}
          />
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              type="submit"
              disabled={isBusy || !isNew}
              className="touch-target"
            >
              {isBusy ? "Renaming" : "Rename"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Mounted while it is open. */
export function DeleteReport({
  report: { id, title, versions },
  onClose,
  onDone,
}: Props) {
  const { isBusy, problem, send } = useChange(onDone)
  return (
    <Dialog open onOpenChange={(next) => !next && !isBusy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete this report?</DialogTitle>
          <DialogDescription className="wrap-break-word">
            {`"${title}" goes${versions.length > 1 ? ` with all of its ${versions.length} versions` : ""}. You cannot get it back.`}
          </DialogDescription>
        </DialogHeader>
        <Problem problem={problem} />
        <DialogFooter>
          <NotNow />
          <Button
            variant="destructive"
            disabled={isBusy}
            onClick={() => void send({ do: "delete", id })}
            className="touch-target"
          >
            {isBusy ? "Deleting" : "Delete the report"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
