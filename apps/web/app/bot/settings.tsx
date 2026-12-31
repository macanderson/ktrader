"use client"

import {
  knowsMoveCash,
  knowsOpenEnds,
  knowsShares,
  ruleOf,
} from "@ktrader/core/bot"
import { DEFAULT_MONEY, moneyWarnings, opensAccount } from "@ktrader/core/money"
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
import { type AmountField, isLossShare, LIMIT_FIELDS, NO_LIMIT } from "./limits"
import {
  BANKROLL_FIELD,
  HALF_LIFE_FIELD,
  hasMoveCash,
  MAX_TRADE_FIELD,
  MIN_TRADE_FIELD,
  type MoneyProblems,
  type MoneyTexts,
  moneyTexts,
  nextTrades,
  parseMoney,
  PRESET_NAMES,
  PRESET_WORDS,
  presetTexts,
  PRIOR_ORDERS_FIELD,
  settingsNow,
  SIZING_FIELDS,
  SIZING_KINDS,
  worthOf,
} from "./money"
import { NextTrades } from "./next-trade"
import { actionWords } from "./words"

const UNITS = { $: ", in dollars", "%": ", in percent", s: ", in seconds" }

/** The name of a field with its unit. An amount that can be a share of the account as well says so. */
const labelOf = ({ label, unit }: AmountField, orShare = false): string =>
  `${label}${unit === null ? "" : orShare && unit === "$" ? ", in dollars or percent" : UNITS[unit]}`

const NO_PROBLEMS: MoneyProblems = { limits: {} }

/** Said once above the amounts that can be shares. */
const SHARE_HELP =
  "The smallest trade, the largest trade, and each loss limit can be a sum in dollars, or a share of the account with a percent sign: 5%. A share grows and shrinks with the account. Money that you pay in or take out never counts as a gain or a loss."

/**
 * The button that opens the trading settings, and the form behind it: the size of
 * the trades, how the stake follows the measured edge, and every limit. On paper
 * the account as well. With real money that is the one at Kalshi, and there is
 * nothing to open.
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
  const mayBeShare = knowsShares(reading.status)
  // While the switch is hidden, what was set stays set.
  const mayMoveCash = !hasAccount && knowsMoveCash(reading.status)
  const showsMoveCash =
    !hasAccount && hasMoveCash(reading.status, current.money)
  const rules = { hasAccount, mayBeOff, mayBeShare, mayMoveCash }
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
  const parsed = parseMoney(texts, rules)
  const problems = isChecked && !parsed.ok ? parsed.problems : NO_PROBLEMS
  const isNew =
    hasAccount &&
    parsed.ok &&
    opensAccount(reading.control.money, parsed.money, startsOver)
  // What the sizes are worked out from: the new account, or the one there is. Null while nobody knows it.
  const known = parsed.ok && isNew ? parsed.money.bankroll : worthOf(reading)
  const worth = known ?? DEFAULT_MONEY.bankroll
  const notes = parsed.ok
    ? moneyWarnings(
        { ...parsed.money, openedTs: 0 },
        parsed.limits,
        known ?? undefined
      )
    : []
  const rule = ruleOf(reading.control)
  const sizing = SIZING_FIELDS[texts.sizing]
  return (
    // The head of a panel does not shrink this. So what was saved stands below the button until the panel has room for one line.
    <div className="flex flex-col items-end gap-2 @2xl/panel:flex-row @2xl/panel:items-center @2xl/panel:gap-3">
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
        className={cn(
          "max-w-52 text-right text-ui font-medium @2xl/panel:max-w-none",
          done === null && "sr-only"
        )}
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
              </fieldset>
            )}
            {showsMoveCash && (
              <fieldset className="grid gap-4">
                <legend className="mb-3 font-medium">Money at Kalshi</legend>
                <SwitchField
                  label="Use the cash in every part of the account"
                  hint="Kalshi keeps your cash in separate parts, and the bot can only spend what is in the part where it trades. While it trades, it moves the rest there. Cash that you move to another part yourself stays there for a day. Money never leaves your account."
                  checked={texts.movesCash}
                  onChange={(movesCash) => change({ movesCash })}
                />
              </fieldset>
            )}
            {/* As sums a preset is worked out from the account value, which only a paper account has. */}
            {(hasAccount || mayBeShare) && (
              <div className="grid gap-2">
                <p id="bot-presets" className="text-ui text-soft">
                  Fill in sizes and loss limits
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
                          current.limits,
                          rules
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
                <p className="text-xs text-muted-foreground">{PRESET_WORDS}</p>
              </div>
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
                label={labelOf(MIN_TRADE_FIELD, mayBeShare)}
                hint={MIN_TRADE_FIELD.hint}
                error={problems.minTrade ?? null}
                value={texts.minTrade}
                maxLength={16}
                onChange={(minTrade) => change({ minTrade })}
              />
              <TextField
                label={labelOf(MAX_TRADE_FIELD, mayBeShare)}
                hint={MAX_TRADE_FIELD.hint}
                error={problems.maxTrade ?? null}
                value={texts.maxTrade}
                maxLength={16}
                onChange={(maxTrade) => change({ maxTrade })}
              />
              {mayBeShare && (
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  {SHARE_HELP}
                </p>
              )}
            </fieldset>
            {/* Only a size by the edge follows the measured edge. The other sizes are the ones that were typed. */}
            {mayBeShare && texts.sizing === "kelly" && (
              <fieldset className="grid gap-4 sm:grid-cols-2">
                <legend className="mb-3 font-medium">Measured edge</legend>
                <SwitchField
                  label="Let the stake follow the measured edge"
                  hint="The bot holds what its settled trades made against what the strategy expected of them. Each stake is multiplied by the share that arrived, from 0% to 100%. At 0% the bot still buys a hundredth of a contract on a signal, or your smallest trade when you set one, when the cash covers it, so it keeps measuring and comes back by itself."
                  checked={texts.follows}
                  onChange={(follows) => change({ follows })}
                  className="sm:col-span-2"
                />
                <TextField
                  label={labelOf(PRIOR_ORDERS_FIELD)}
                  hint={PRIOR_ORDERS_FIELD.hint}
                  error={problems.priorOrders ?? null}
                  value={texts.priorOrders}
                  maxLength={16}
                  onChange={(priorOrders) => change({ priorOrders })}
                />
                <TextField
                  label={labelOf(HALF_LIFE_FIELD)}
                  hint={HALF_LIFE_FIELD.hint}
                  error={problems.halfLifeDays ?? null}
                  value={texts.halfLifeDays}
                  maxLength={16}
                  onChange={(halfLifeDays) => change({ halfLifeDays })}
                />
              </fieldset>
            )}
            <fieldset className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
              <legend className="mb-3 font-medium">Limits</legend>
              {LIMIT_FIELDS.map((field) => (
                <TextField
                  key={field.key}
                  label={labelOf(field, mayBeShare && isLossShare(field.key))}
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
          {/* Outside the live region below: it changes with every key, and nobody wants that read out. */}
          {parsed.ok && (
            <div className="grid gap-2 text-ui">
              <h3 className="font-medium">
                The next trade with these settings
              </h3>
              <NextTrades
                trades={nextTrades(
                  parsed.money,
                  parsed.limits,
                  worth,
                  rule,
                  reading.status?.edge?.share
                )}
                rule={rule}
                first={
                  isNew
                    ? "The new account"
                    : known === null
                      ? "An account of"
                      : "The account now"
                }
              />
            </div>
          )}
          <div aria-live="polite" className="grid gap-2 text-ui">
            {notes.map((note) => (
              <p key={note}>{note}</p>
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
