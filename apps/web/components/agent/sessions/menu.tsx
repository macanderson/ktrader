"use client"

/** What can be done with one session: its topic, archive it and delete it. */
import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ktrader/ui/components/dropdown-menu"
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  EllipsisIcon,
  Trash2Icon,
} from "lucide-react"
import * as React from "react"

import { NotNow, Problem } from "@/app/bot/actions"
import {
  isOneOf,
  type SessionChange,
  type SessionRow,
  TOPIC_NAMES,
  TOPICS,
} from "@/lib/agent/sessions"
import { changeSession, problemOf } from "@/lib/agent/sessions-client"

/** Tall enough for a finger. */
const ENTRY = "pointer-coarse:min-h-11"

export function SessionMenu({
  row,
  onProblem,
  onChanged,
  onDeleted,
}: {
  row: SessionRow
  onProblem: (problem: string | null) => void
  onChanged: () => void
  onDeleted: () => void
}) {
  const { kind, id, title, topic, isArchived } = row
  const [isAsking, setAsking] = React.useState(false)
  async function change(asked: SessionChange): Promise<void> {
    onProblem(null)
    const reply = await changeSession(asked)
    onProblem(problemOf(reply))
    onChanged()
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              aria-label={`More for ${title}`}
              className="shrink-0 text-muted-foreground touch-target"
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem
            className={ENTRY}
            onClick={() =>
              void change({ do: "archive", kind, id, archived: !isArchived })
            }
          >
            {isArchived ? (
              <ArchiveRestoreIcon aria-hidden="true" />
            ) : (
              <ArchiveIcon aria-hidden="true" />
            )}
            {isArchived ? "Bring back" : "Archive"}
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            className={ENTRY}
            onClick={() => setAsking(true)}
          >
            <Trash2Icon aria-hidden="true" />
            Delete
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Topic</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={topic}
              onValueChange={(next: unknown) => {
                if (isOneOf(TOPICS, next))
                  void change({ do: "topic", kind, id, topic: next })
              }}
            >
              {TOPICS.map((one) => (
                <DropdownMenuRadioItem key={one} value={one} className={ENTRY}>
                  {TOPIC_NAMES[one]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DeleteSession
        row={row}
        isOpen={isAsking}
        close={() => setAsking(false)}
        onDeleted={onDeleted}
      />
    </>
  )
}

/** Asks once, with the name of the session. */
function DeleteSession({
  row: { kind, id, title, status },
  isOpen,
  close,
  onDeleted,
}: {
  row: SessionRow
  isOpen: boolean
  close: () => void
  onDeleted: () => void
}) {
  const [isBusy, setBusy] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  const goesOn = status === "working" || status === "queued"
  async function remove(): Promise<void> {
    setBusy(true)
    setProblem(null)
    const reply = await changeSession({ do: "delete", kind, id })
    setBusy(false)
    if (!reply.ok) return setProblem(problemOf(reply))
    close()
    onDeleted()
  }
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (next || isBusy) return
        setProblem(null)
        close()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {kind === "chat"
              ? "Delete this conversation?"
              : goesOn
                ? "Stop and delete this coding session?"
                : "Delete this coding session?"}
          </DialogTitle>
          <DialogDescription className="break-words">
            “{title}”{" "}
            {kind === "chat"
              ? "goes with all its messages. What the agent changed stays as it is, and in the list of changes."
              : "goes with everything it was asked, said and did. Its branch, its pull request and what was merged stay on GitHub."}{" "}
            This cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <Problem problem={problem} />
        <DialogFooter>
          <NotNow />
          <Button
            variant="destructive"
            disabled={isBusy}
            onClick={() => void remove()}
            className="touch-target"
          >
            {isBusy
              ? "Deleting"
              : goesOn && kind === "coding"
                ? "Stop and delete"
                : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
