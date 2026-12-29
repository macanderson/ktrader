"use client"

import { knowsOpenEnds } from "@ktrader/core/bot"
import { moneyWarnings, opensAccount } from "@ktrader/core/money"
import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import { SelectField, SwitchField, TextField } from "@ktrader/ui/kit/field"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { NotNow, Problem, type SendCommand, useSend, Words } from "./actions"
import type { BotReading } from "./api"
import { type AmountField, LIMIT_FIELDS, NO_LIMIT } from "./limits"
import {
  BANKROLL_FIELD,
  MAX_TRADE_FIELD,
  MIN_TRADE_FIELD,
  type MoneyProblems,
  type MoneyTexts,
  moneyTexts,
  parseMoney,
  PRESET_NAMES,
  presetTexts,
  settingsNow,
  SIZING_FIELDS,
  SIZING_KINDS,
} from "./money"
import { actionWords } from "./words"

const UNITS = { $: ", in dollars", "%": ", in percent", s: ", in seconds" }
const labelOf = ({ label, unit }: AmountField): string =>
  `${label}${unit === null ? "" : UNITS[unit]}`

const NO_PROBLEMS: MoneyProblems = { limits: {} }

/**
 * The button that opens the trading settings, and the form behind it: the size of
 * the trades and every limit. On paper the account as well. With real money that
 * is the one at Kalshi, and there is nothing to open.
 */
export function ChangeSettings({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  const current = settingsNow(reading)
  const hasAccount = reading.side === "paper"
  const mayBeOff = knowsOpenEnds(reading.status)
  const [isOpen, setOpen] = React.useState(false)
  const [typed, setTyped] = React.useState<MoneyTexts | null>(null)
  const [startsOver, setStartsOver] = React.useState(false)
  const [isChecked, setChecked] = React.useState(false)
  const [done, setDone] = React.useState<string | null>(null)
  const { isSending, problem, send, forget } = useSend(onCommand, (sent) => {
    setOpen(false)
    setDone(sent.text)
  })
  const texts = typed ?? moneyTexts(current.money, current.limits)
  const change = (changes: Partial<MoneyTexts>): void =>
    setTyped({ ...texts, ...changes })
  const parsed = parseMoney(texts, { hasAccount, mayBeOff })
  const problems = isChecked && !parsed.ok ? parsed.problems : NO_PROBLEMS
  const isNew =
    hasAccount &&
    parsed.ok &&
    opensAccount(reading.control.money, parsed.money, startsOver)
  const warnings = parsed.ok
    ? moneyWarnings({ ...parsed.money, openedTs: 0 }, parsed.limits)
    : []
  const sizing = SIZING_FIELDS[texts.sizing]
  return (
    <div className="flex flex-wrap items-center justify-end gap-3">
      <Button
        onClick={() => {
          forget()
          setDone(null)
          setTyped(null)
          setStartsOver(false)
          setChecked(false)
          setOpen(true)
        }}
        className="touch-target"
      >
        Change settings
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
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Change trading settings</DialogTitle>
            <Words lines={actionWords("money", reading, now)} />
          </DialogHeader>
          <form
            id="bot-settings"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              setChecked(true)
              if (parsed.ok)
                void send({
                  kind: "money",
                  money: parsed.money,
                  limits: parsed.limits,
                  newAccount: startsOver,
                })
            }}
            className="grid gap-6"
          >
            {hasAccount && (
              <fieldset className="grid gap-4">
                <legend className="mb-3 font-medium">Paper account</legend>
                <TextField
                  label={labelOf(BANKROLL_FIELD)}
                  hint={BANKROLL_FIELD.hint}
                  error={problems.bankroll ?? null}
                  value={texts.bankroll}
                  maxLength={16}
                  onChange={(bankroll) => change({ bankroll })}
                />
                <SwitchField
                  label="Start over with a new account"
                  hint="Your trade record stays."
                  checked={startsOver}
                  onChange={setStartsOver}
                />
                <div className="grid gap-2">
                  <p id="bot-presets" className="text-ui text-soft">
                    Fill in sizes and loss limits for this account
                  </p>
                  <div
                    role="group"
                    aria-labelledby="bot-presets"
                    className="flex flex-wrap gap-2"
                  >
                    {PRESET_NAMES.map(({ name, label }) => (
                      <Button
                        key={name}
                        type="button"
                        variant="outline"
                        onClick={() => {
                          const filled = presetTexts(
                            name,
                            texts,
                            current.limits
                          )
                          if (filled) setTyped(filled)
                          else setChecked(true)
                        }}
                        className="touch-target"
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Steady risks up to 10% of the account on one trade. Bold
                    risks up to 25%. All in can lose the whole account on one
                    trade.
                  </p>
                </div>
              </fieldset>
            )}
            <fieldset className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-3 font-medium">Trade size</legend>
              <SelectField
                label="How the bot picks the size"
                value={texts.sizing}
                onChange={(picked) => change({ sizing: picked })}
                choices={SIZING_KINDS.map((kind) => ({
                  value: kind,
                  label: SIZING_FIELDS[kind].choice,
                }))}
              />
              <TextField
                label={labelOf(sizing)}
                hint={sizing.hint}
                error={problems.amount ?? null}
                value={texts.amounts[texts.sizing]}
                maxLength={16}
                onChange={(amount) =>
                  change({
                    amounts: { ...texts.amounts, [texts.sizing]: amount },
                  })
                }
              />
              <TextField
                label={labelOf(MIN_TRADE_FIELD)}
                hint={MIN_TRADE_FIELD.hint}
                error={problems.minTrade ?? null}
                value={texts.minTrade}
                maxLength={16}
                onChange={(minTrade) => change({ minTrade })}
              />
              <TextField
                label={labelOf(MAX_TRADE_FIELD)}
                hint={MAX_TRADE_FIELD.hint}
                error={problems.maxTrade ?? null}
                value={texts.maxTrade}
                maxLength={16}
                onChange={(maxTrade) => change({ maxTrade })}
              />
            </fieldset>
            <fieldset className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
              <legend className="mb-3 font-medium">Limits</legend>
              {LIMIT_FIELDS.map((field) => (
                <TextField
                  key={field.key}
                  label={labelOf(field)}
                  hint={field.hint}
                  error={problems.limits[field.key] ?? null}
                  value={texts.limits[field.key]}
                  maxLength={16}
                  placeholder={mayBeOff ? NO_LIMIT : undefined}
                  onChange={(value) =>
                    change({ limits: { ...texts.limits, [field.key]: value } })
                  }
                />
              ))}
            </fieldset>
          </form>
          <div aria-live="polite" className="grid gap-2 text-ui">
            {warnings.map((warning) => (
              <p key={warning} className="font-medium text-warn">
                {warning}
              </p>
            ))}
            {isNew && (
              <p>
                This opens a new account with ${texts.bankroll.replace("$", "")}
                . What the old one holds stays open until the result.{" "}
                {mayBeOff
                  ? "A bot that is on then goes on with the new account."
                  : "The run ends. Start the bot again after that."}
              </p>
            )}
            {isChecked && !parsed.ok && (
              <p className="font-medium text-destructive">
                Some fields need another value. Look for the red lines.
              </p>
            )}
          </div>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              type="submit"
              form="bot-settings"
              disabled={isSending}
              className="touch-target"
            >
              {isSending ? "Saving" : "Save settings"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
