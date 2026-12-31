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
import {
  NumberField,
  SelectField,
  SwitchField,
  TextField,
} from "@ktrader/ui/kit/field"
import { Segmented } from "@ktrader/ui/kit/segmented"
import * as React from "react"

import { NotNow, Problem } from "@/app/bot/actions"
import { ScoresHere } from "@/app/bot/plan-editor"
import { ruleNamed } from "@/app/bot/plan-set"
import { SIDES } from "@/app/bot/side"
import {
  emptyForm,
  fitted,
  nameOf,
  type NewBotForm,
  newContracts,
  newStrategies,
  noneLeft,
  type Others,
  othersWords,
  readForm,
} from "@/app/bots/new-bot"
import { usePicks } from "@/app/strategies/use-picks"
import { ConfirmStrategies } from "@/components/strategies/confirm"

import { type ChangeList, useListChange } from "./change"

const WHAT = {
  paper:
    "It trades one strategy with practice money of its own, beside every other bot.",
  real: "It trades one strategy on one contract type, with its share of the money in your Kalshi account.",
} as const

/** Makes a bot: which money, which strategy, on which contracts, and with real money its share of the capital. */
export function NewBot({
  others,
  problem: stopped,
  strategy,
  gone,
  onChange,
}: {
  others: Others
  /** Why none can be made right now. Null when one can. */
  problem: string | null
  /** The strategy that the page was asked for, as `strategyChoices` names it. The form then opens by itself. */
  strategy?: string
  /** `BotsView.gone`. */
  gone: readonly string[]
  onChange: ChangeList
}) {
  const [form, setForm] = React.useState<NewBotForm | null>(() =>
    strategy === undefined ? null : emptyForm(others, strategy, gone)
  )
  const closed = stopped ?? noneLeft(gone)
  const [isChecked, setChecked] = React.useState(false)
  const [isAsking, setAsking] = React.useState(false)
  const { isSending, problem, send, forget } = useListChange(onChange, () => {
    setAsking(false)
    setForm(null)
  })
  const { scores } = usePicks(form !== null)
  const shown = form ?? emptyForm(others, strategy, gone)
  const read = readForm(shown, others)
  const wrong = isChecked && !read.ok ? read : null
  const makes = shown.starts ? "Make and start it" : "Make it"
  const change = (next: Partial<NewBotForm>): void => {
    forget()
    setForm(fitted({ ...shown, ...next }, others))
  }
  return (
    <>
      <Button
        onClick={() => {
          forget()
          setChecked(false)
          setForm(emptyForm(others, strategy, gone))
        }}
        className="touch-target"
      >
        New bot
      </Button>
      <Dialog
        open={form !== null}
        onOpenChange={(next) => {
          if (!next && !isSending) setForm(null)
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto data-nested-dialog-open:opacity-0">
          <DialogHeader>
            <DialogTitle>New bot</DialogTitle>
            <DialogDescription>{closed ?? WHAT[shown.side]}</DialogDescription>
          </DialogHeader>
          {closed === null && (
            <form
              id="new-bot"
              noValidate
              onSubmit={(event) => {
                event.preventDefault()
                setChecked(true)
                if (!read.ok) return
                forget()
                setAsking(true)
              }}
              className="grid gap-4"
            >
              <Segmented
                label="Which money it trades with"
                segments={[...SIDES].reverse()}
                value={shown.side}
                onChange={(side) => change({ side })}
              />
              <SelectField
                label="Strategy"
                value={shown.strategy}
                choices={newStrategies(gone)}
                onChange={(next) => change({ strategy: next })}
              />
              <SelectField
                label="Contracts"
                value={shown.series}
                choices={newContracts(shown, others)}
                onChange={(series) => change({ series })}
              />
              <ScoresHere
                rule={ruleNamed(shown.strategy, null)}
                series={shown.series}
                scores={scores}
              />
              {shown.side === "real" && (
                <NumberField
                  label="Share of the capital"
                  hint="All bots with real money share 100% of what the account has at the moment of a trade. The share of a bot that is off goes to the ones that are on."
                  unit="%"
                  value={shown.percent}
                  onChange={(percent) => change({ percent })}
                  fact={othersWords(shown, others)}
                  error={wrong?.share ?? null}
                />
              )}
              <TextField
                label="Name"
                maxLength={40}
                value={nameOf(shown, others)}
                onChange={(name) => change({ name })}
              />
              <SwitchField
                label="Start it now"
                checked={shown.starts}
                onChange={(starts) => change({ starts })}
              />
            </form>
          )}
          <Problem problem={wrong?.problem ?? null} />
          <DialogFooter>
            <NotNow />
            {closed === null && (
              <Button
                type="submit"
                form="new-bot"
                disabled={isSending}
                className="touch-target"
              >
                {makes}
              </Button>
            )}
          </DialogFooter>
          <ConfirmStrategies
            ask={
              read.ok
                ? {
                    title: `Make the bot "${read.change.name}"?`,
                    lines: ["This is all that it trades."],
                    plan: read.plan,
                    scores,
                    yes: makes,
                    sending: "Making it",
                  }
                : null
            }
            isOpen={isAsking}
            isBusy={isSending}
            problem={problem}
            close={() => setAsking(false)}
            onYes={() => {
              if (read.ok) void send(read.change)
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  )
}
