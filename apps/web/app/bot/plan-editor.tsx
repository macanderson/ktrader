"use client"

import type { BotPlan, Rule } from "@ktrader/core"
import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import { NumberField, SelectField, SwitchField } from "@ktrader/ui/kit/field"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { scoresHere, type ScoreBook } from "@/app/strategies/picked"
import { ConfirmStrategies, TradesNow } from "@/components/strategies/confirm"
import { KScorePair } from "@/components/strategy-results/k-scores"

import { NotNow, Problem, type SendCommand, useSend, Words } from "./actions"
import {
  addLeg,
  coinChoices,
  editOf,
  type EditLeg,
  madeFor,
  parseEdit,
  ruleNamed,
  type SetLeg,
  strategyChoices,
  withGrows,
  withPercent,
  withSeries,
  withStrategy,
} from "./plan-set"

/** A strategy of the editor with a key that stays its own while others come and go. */
interface Row {
  key: number
  leg: EditLeg
}

/** The editor as it was opened: its strategies, and the plan that their names are read against. */
interface Draft {
  plan: BotPlan | null
  rows: Row[]
  next: number
  /** Whether "assign" was pressed, so that what is wrong shows. */
  isChecked: boolean
  /** Whether `plan` is one that the bot got from elsewhere while the editor was open. */
  isNewer: boolean
}

const draftOf = (plan: BotPlan | null): Draft => {
  const rows = editOf(plan).map((leg, key) => ({ key, leg }))
  return { plan, rows, next: rows.length, isChecked: false, isNewer: false }
}

/**
 * Changes what the bot trades: a list of strategies, each with its rule, its
 * coin and its share of the stake. One button opens a dialog that says what the
 * change will do. Its button there asks once more, with every strategy and its K scores,
 * and only that gives the command.
 */
export function ChangeStrategies({
  plan,
  gone,
  lines,
  scores,
  onCommand,
}: {
  /** The plan as the bot's commands hold it. */
  plan: BotPlan | null
  /** The strategies that the owner deleted, by `bodyHash`. They are no choice. */
  gone: readonly string[]
  /** What the change will do, a paragraph each. */
  lines: readonly string[]
  /** Null until they have been read. */
  scores: ScoreBook | null
  onCommand: SendCommand
}) {
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [done, setDone] = React.useState<string | null>(null)
  const [isAsking, setAsking] = React.useState(false)
  const { isSending, problem, send, forget } = useSend(onCommand, (sent) => {
    setAsking(false)
    setDraft(null)
    setDone(sent.text)
  })
  const rows = draft?.rows ?? []
  const parsed = parseEdit(
    rows.map(({ leg }) => leg),
    draft?.plan ?? null
  )
  const assigns =
    rows.length === 1 ? "Assign this strategy" : "Assign these strategies"
  // What is wrong shows once "assign" was pressed, and then follows what is typed.
  const wrong = draft?.isChecked === true && !parsed.ok ? parsed : null
  const change = (key: number, to: (leg: EditLeg) => EditLeg): void => {
    forget()
    setDraft(
      (was) =>
        was && {
          ...was,
          rows: was.rows.map((row) =>
            row.key === key ? { ...row, leg: to(row.leg) } : row
          ),
        }
    )
  }
  const assign = async (legs: SetLeg[], on: BotPlan | null): Promise<void> => {
    const { botNow } = await send(madeFor({ kind: "assign_set", legs }, on))
    if (botNow === undefined) return
    const { plan: now } = botNow.control
    // Back to what was entered, which now stands against the plan of now.
    setAsking(false)
    setDraft(
      (was) => was && { ...was, plan: now, isChecked: true, isNewer: true }
    )
  }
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
            setDraft(draftOf(plan))
          }}
          className="touch-target"
        >
          Change strategies
        </Button>
      </div>
      <Dialog
        open={draft !== null}
        onOpenChange={(next) => {
          if (!next && !isSending) setDraft(null)
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto data-nested-dialog-open:opacity-0 sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Change strategies</DialogTitle>
            <Words lines={lines} />
          </DialogHeader>
          <form
            id="bot-plan"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              setDraft((was) => was && { ...was, isChecked: true })
              if (!parsed.ok) return
              forget()
              setAsking(true)
            }}
            className="grid gap-4"
          >
            <ol className="grid gap-3">
              {rows.map(({ key, leg }, index) => (
                <li
                  key={key}
                  aria-label={`Strategy ${index + 1}`}
                  className="grid gap-3 rounded-xl border bg-card p-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <p className="font-medium">Strategy {index + 1}</p>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Remove strategy ${index + 1}`}
                      onClick={() => {
                        forget()
                        setDraft(
                          (was) =>
                            was && {
                              ...was,
                              rows: was.rows.filter((row) => row.key !== key),
                            }
                        )
                      }}
                      className="touch-target"
                    >
                      Remove
                    </Button>
                  </div>
                  <SelectField
                    label="Rule"
                    value={leg.strategy}
                    choices={strategyChoices(
                      draft?.plan ?? null,
                      leg.strategy,
                      gone
                    )}
                    onChange={(strategy) =>
                      change(key, (was) =>
                        withStrategy(was, strategy, draft?.plan ?? null)
                      )
                    }
                  />
                  {leg.markets.map((market, line) => (
                    <div
                      // A strategy's lines never change places.
                      key={line}
                      className="grid gap-x-4 gap-y-3 sm:grid-cols-2"
                    >
                      <SelectField
                        label="Coin"
                        value={market.series}
                        choices={coinChoices(
                          leg.strategy,
                          draft?.plan ?? null,
                          market.series
                        )}
                        onChange={(series) =>
                          change(key, (was) => withSeries(was, line, series))
                        }
                      />
                      <NumberField
                        label="Share of the stake"
                        unit="%"
                        value={market.percent}
                        error={wrong?.shares[index]?.[line] ?? null}
                        onChange={(percent) =>
                          change(key, (was) => withPercent(was, line, percent))
                        }
                      />
                      <ScoresHere
                        rule={ruleNamed(leg.strategy, draft?.plan ?? null)}
                        series={market.series}
                        scores={scores}
                      />
                      {/* A whole stake or more has nothing to grow to. */}
                      {market.percent !== null && market.percent < 100 && (
                        <SwitchField
                          label="Grows while its own trades prove it"
                          checked={market.grows === true}
                          onChange={(grows) =>
                            change(key, (was) => withGrows(was, line, grows))
                          }
                          className="sm:col-span-2"
                        />
                      )}
                    </div>
                  ))}
                </li>
              ))}
            </ol>
            <div>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  forget()
                  setDraft(
                    (was) =>
                      was && {
                        ...was,
                        next: was.next + 1,
                        rows: [
                          ...was.rows,
                          ...addLeg(
                            was.rows.map(({ leg }) => leg),
                            was.plan
                          )
                            .slice(-1)
                            .map((leg) => ({ key: was.next, leg })),
                        ],
                      }
                  )
                }}
                className="touch-target"
              >
                Add a strategy
              </Button>
            </div>
          </form>
          {draft?.isNewer === true && (
            <>
              <Problem problem={problem} />
              <TradesNow plan={draft.plan} />
            </>
          )}
          <Problem problem={wrong?.problem ?? null} />
          <DialogFooter>
            <NotNow />
            <Button
              type="submit"
              form="bot-plan"
              disabled={isSending}
              className="touch-target"
            >
              {assigns}
            </Button>
          </DialogFooter>
          <ConfirmStrategies
            ask={
              parsed.ok
                ? {
                    title: "Trade these strategies?",
                    lines: ["This is all that the bot trades then."],
                    plan: parsed.plan,
                    scores,
                    yes: assigns,
                    sending: "Assigning",
                  }
                : null
            }
            isOpen={isAsking}
            isBusy={isSending}
            problem={problem}
            close={() => setAsking(false)}
            onYes={() => {
              if (parsed.ok) void assign(parsed.legs, draft?.plan ?? null)
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  )
}

/**
 * The K scores of the chosen rule on the chosen contracts. They follow every choice. Some versions
 * never get any (`neverFollowedProblem`), so nothing here says that scores are to come.
 */
export function ScoresHere({
  rule,
  series,
  scores,
}: {
  rule: Rule | null
  series: string
  scores: ScoreBook | null
}) {
  return (
    <div className="sm:col-span-2">
      <KScorePair
        scores={
          rule === null || scores === null
            ? null
            : scoresHere(scores, rule, series)
        }
        unscored={scores === null ? "Scores not read yet" : "No scores"}
      />
    </div>
  )
}
