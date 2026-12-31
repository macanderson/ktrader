"use client"

import {
  type ListedBot,
  sharesProblem,
  WHOLE_SHARE,
} from "@ktrader/core/bots/list"
import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import { NumberField } from "@ktrader/ui/kit/field"
import * as React from "react"

import { NotNow, Problem } from "@/app/bot/actions"
import { shareWords } from "@/app/bots/words"

import { type ChangeList, useListChange } from "./change"

/** Percent as it is typed. Null while it is no number. */
type Percents = Readonly<Record<string, number | null>>

/** Shares out the capital among the bots with real money. Together they always have all of it. */
export function ShareOut({
  bots,
  onChange,
}: {
  /** Those with real money. */
  bots: readonly ListedBot[]
  onChange: ChangeList
}) {
  const [percents, setPercents] = React.useState<Percents | null>(null)
  const [isChecked, setChecked] = React.useState(false)
  const { isSending, problem, send, forget } = useListChange(onChange, () =>
    setPercents(null)
  )
  const shares = Object.fromEntries(
    bots.map(({ id }) => [id, Math.round((percents?.[id] ?? Number.NaN) * 100)])
  )
  const sum = bots.reduce((all, { id }) => all + (shares[id] || 0), 0)
  const wrong = sharesProblem(bots, shares)
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          forget()
          setChecked(false)
          setPercents(
            Object.fromEntries(
              bots.map(({ id, share }) => [id, (share ?? 0) / 100])
            )
          )
        }}
        className="touch-target"
      >
        Change shares
      </Button>
      <Dialog
        open={percents !== null}
        onOpenChange={(next) => {
          if (!next && !isSending) setPercents(null)
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Share out the capital</DialogTitle>
            <DialogDescription>
              Each bot sizes its next trade by its share of what the account has
              at that moment.
            </DialogDescription>
          </DialogHeader>
          <form
            id="shares"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              setChecked(true)
              if (wrong === null) void send({ kind: "shares", shares })
            }}
            className="grid gap-4"
          >
            {bots.map(({ id, name }) => (
              <NumberField
                key={id}
                label={name}
                unit="%"
                value={percents?.[id] ?? null}
                onChange={(percent) => {
                  forget()
                  setPercents((was) => was && { ...was, [id]: percent })
                }}
              />
            ))}
            <p
              aria-live="polite"
              className="flex justify-between border-t pt-3 text-ui tabular-nums"
            >
              <span className="text-muted-foreground">Together</span>
              <span className="font-medium">
                {shareWords(sum)}
                {sum < WHOLE_SHARE && `, ${shareWords(WHOLE_SHARE - sum)} left`}
                {sum > WHOLE_SHARE &&
                  `, ${shareWords(sum - WHOLE_SHARE)} too much`}
              </span>
            </p>
          </form>
          <Problem problem={(isChecked ? wrong : null) ?? problem} />
          <DialogFooter>
            <NotNow />
            <Button
              type="submit"
              form="shares"
              disabled={isSending}
              className="touch-target"
            >
              {isSending ? "Sharing out" : "Share it out"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
