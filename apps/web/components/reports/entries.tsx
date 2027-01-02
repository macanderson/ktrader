"use client"

import type { LedgerTransfer } from "@ktrader/core/records/statement-cash"
import { Button } from "@ktrader/ui/components/button"
import { SelectField, TextField } from "@ktrader/ui/kit/field"
import { Folded } from "@ktrader/ui/kit/folded"
import { dollars, fullDate } from "@ktrader/ui/lib/format"
import * as React from "react"

import { askServer } from "@/app/bot/client"
import { STATEMENT_ENTRIES_URL } from "@/app/reports/api"
import {
  type Entry,
  ENTRY_KINDS,
  ENTRY_WORDS,
  type EntryKind,
} from "@/app/reports/entries"
import { transferWords } from "@/app/reports/words"
import { ownerFetch } from "@/lib/owner/leave"

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
})

/** Lines of the cash that no list of Kalshi has: one by one, or from a file. */
function Form({ today, onChange }: { today: string; onChange: () => void }) {
  const [entry, setEntry] = React.useState<Entry>({
    ...{ day: today, kind: "interest", amount: "", note: "" },
  })
  const [lines, setLines] = React.useState<LedgerTransfer[]>([])
  const [said, setSaid] = React.useState<string | null>(null)
  const [isBusy, setBusy] = React.useState(false)
  // Goes up after each change, so the list is read again.
  const [round, setRound] = React.useState(0)
  React.useEffect(() => {
    let isStale = false
    void askServer<LedgerTransfer[]>(
      ownerFetch,
      STATEMENT_ENTRIES_URL,
      {}
    ).then((reply) => {
      if (reply.ok && !isStale) setLines(reply.value)
    })
    return () => {
      isStale = true
    }
  }, [round])
  const send = async (body: unknown, done: string): Promise<void> => {
    setBusy(true)
    const reply = await askServer<unknown>(
      ownerFetch,
      STATEMENT_ENTRIES_URL,
      json(body)
    )
    setBusy(false)
    if (!reply.ok) {
      setSaid(
        reply.refusal === "offline"
          ? "ktrader's server did not answer. Check your connection and try again."
          : reply.refusal.error
      )
      return
    }
    setSaid(done)
    setEntry((before) => ({ ...before, amount: "", note: "" }))
    setRound((count) => count + 1)
    onChange()
  }
  const set =
    (key: keyof Entry) =>
    (value: string): void =>
      setEntry((before) => ({ ...before, [key]: value }))
  return (
    <div className="grid gap-5">
      <form
        className="grid max-w-3xl items-end gap-4 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(event) => {
          event.preventDefault()
          void send({ add: entry }, "Added.")
        }}
      >
        <TextField
          label="Day"
          type="date"
          max={today}
          value={entry.day}
          onChange={set("day")}
        />
        <SelectField<EntryKind>
          label="Kind"
          value={entry.kind}
          onChange={set("kind")}
          choices={ENTRY_KINDS.map((value) => ({
            ...{ value, label: ENTRY_WORDS[value] },
          }))}
        />
        <TextField
          label="Amount in dollars"
          value={entry.amount}
          placeholder="12.50"
          maxLength={20}
          onChange={set("amount")}
        />
        <TextField
          label="What it was"
          value={entry.note}
          maxLength={120}
          onChange={set("note")}
        />
        <Button type="submit" disabled={isBusy} className="w-fit touch-target">
          Add line
        </Button>
      </form>
      <label className="grid w-fit gap-1.5 text-ui text-soft">
        Or a CSV file with the columns day, kind, amount, note
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={isBusy}
          className="text-ui"
          onChange={(event) => {
            const [file] = event.target.files ?? []
            event.target.value = ""
            if (file)
              void file
                .text()
                .then((text) => send({ file: text }, "The file was read."))
          }}
        />
      </label>
      <p role="status" className="text-ui text-muted-foreground empty:hidden">
        {said}
      </p>
      {lines.length > 0 && (
        <ul className="grid max-w-3xl gap-2 text-ui" aria-label="Entered lines">
          {lines.map((line) => {
            const [what, how] = transferWords(line)
            return (
              <li key={line.id} className="flex items-baseline gap-4">
                <span className="tabular-nums">{fullDate(line.ts)}</span>
                <span className="min-w-0 flex-1">
                  {what}, {how}
                </span>
                <span className="tabular-nums">{dollars(line.amount)}</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="touch-target"
                  disabled={isBusy}
                  aria-label={`Remove ${what} of ${fullDate(line.ts)}`}
                  onClick={() => void send({ remove: line.id }, "Removed.")}
                >
                  Remove
                </Button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** Mounted when it is opened, so that nobody reads the lines who does not want them. */
export const Entries = (props: { today: string; onChange: () => void }) => (
  <div className="mt-5">
    <Folded title="Add what Kalshi does not list">
      <Form {...props} />
    </Folded>
  </div>
)
