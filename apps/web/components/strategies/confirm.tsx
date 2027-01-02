"use client"

/**
 * The question before a bot gets strategies, wherever they are picked: all that it would
 * trade then, asset class by asset class, with both K scores beside each. It informs, and
 * its button always works.
 */
import type { BotPlan } from "@ktrader/core"
import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import * as React from "react"

import { NotNow, Problem, Words } from "@/app/bot/actions"
import type { Sent } from "@/app/bot/store"
import {
  pickedOf,
  type ScoreBook,
  type TwoScores,
} from "@/app/strategies/picked"
import { KScore, KScorePair } from "@/components/strategy-results/k-scores"
import { K_PROFIT, K_SAFETY } from "@/components/strategy-results/words"

/** Every strategy of a plan with its scores. */
export function PickedStrategies({
  plan,
  scores: book,
}: {
  plan: BotPlan
  /** Null until they have been read. */
  scores: ScoreBook | null
}) {
  return (
    <table className="w-full text-ui">
      <caption className="sr-only">
        What the bot trades then, with both K scores
      </caption>
      <thead className="text-muted-foreground">
        <tr className="[&>th]:pb-1 [&>th]:text-left [&>th]:font-medium">
          <th scope="col">Strategy</th>
          <th scope="col" className="w-18 pl-2 sm:w-24 sm:pl-4">
            <span aria-hidden="true">Profit</span>
            <span className="sr-only">{K_PROFIT}</span>
          </th>
          <th scope="col" className="w-18 pl-2 sm:w-24 sm:pl-4">
            <span aria-hidden="true">Safety</span>
            <span className="sr-only">{K_SAFETY}</span>
          </th>
        </tr>
      </thead>
      {pickedOf(plan, book ?? {}).map(({ of, lines }) => (
        <tbody key={of.id} className="divide-y border-t">
          <tr>
            <th
              scope="rowgroup"
              colSpan={3}
              className="pt-3 pb-1.5 text-left font-semibold"
            >
              {of.name}
            </th>
          </tr>
          {lines.map(({ key, strategy, contracts, share, stake, scores }) => (
            <tr key={key} className="align-top [&>*]:py-2.5">
              <th scope="row" className="text-left font-normal">
                <span className="block font-medium text-pretty">
                  {contracts}
                </span>
                <span className="block text-pretty text-soft">
                  {strategy}
                  {share !== 1 && `, ${stake}`}
                </span>
              </th>
              {scores === null ? (
                <td colSpan={2} className="pl-2 text-muted-foreground sm:pl-4">
                  {book === null ? "Not read yet" : "No scores yet"}
                </td>
              ) : (
                (["profit", "safety"] as const).map((one) => (
                  <td key={one} className="pl-2 sm:pl-4">
                    <KScore
                      value={scores[one]}
                      className="text-lg font-semibold"
                    />
                  </td>
                ))
              )}
            </tr>
          ))}
        </tbody>
      ))}
    </table>
  )
}

/** What a bot trades now, after a change was refused because its page did not know of that plan. */
export function TradesNow({
  plan,
  bot = "bot",
}: {
  plan: BotPlan | null
  /** Its name for the middle of a sentence, where nothing around this says which bot it is. */
  bot?: string
}) {
  const id = React.useId()
  return (
    <section
      aria-labelledby={id}
      className="grid gap-1.5 rounded-xl border bg-card p-4 text-ui"
    >
      <h3 id={id} className="font-medium">
        What the {bot} trades now
      </h3>
      {plan === null ? (
        <p>Nothing is assigned to it.</p>
      ) : (
        <>
          {plan.kind === "rule" && plan.counted && (
            <p>It is on the paper run.</p>
          )}
          <ul className="grid list-disc gap-1 pl-5">
            {pickedOf(plan, {})
              .flatMap(({ lines }) => lines)
              .map(({ key, strategy, contracts, stake }) => (
                <li key={key}>
                  {contracts}: {strategy}, {stake}
                </li>
              ))}
          </ul>
        </>
      )}
    </section>
  )
}

/** What is asked before a plan goes to a bot. */
export interface StrategiesAsk {
  title: string
  /** What the button does, a paragraph each. */
  lines: readonly string[]
  /** What the bot trades then. */
  plan: BotPlan
  /** Null until they have been read. */
  scores: ScoreBook | null
  /** Of a setup, which was tested as one account: its scores as a whole. */
  together?: { scores: TwoScores | null }
  /** The button that goes on, and while its command is on the way. */
  yes: string
  sending: string
}

export function ConfirmStrategies({
  ask,
  isOpen,
  isBusy,
  problem,
  botNow,
  close,
  onYes,
  other,
}: {
  /** The last one stays while the dialog closes. Null before the first. */
  ask: StrategiesAsk | null
  isOpen: boolean
  isBusy: boolean
  /** Why the command did not work, as a sentence. */
  problem: string | null
  /** `Sent.botNow` of the last press. What it trades stands above what it would trade then. */
  botNow?: Sent["botNow"]
  close: () => void
  onYes: () => void
  /** Another way to go on, between the two buttons. */
  other?: React.ReactNode
}) {
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next && !isBusy) close()
      }}
    >
      {ask !== null && (
        <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{ask.title}</DialogTitle>
            <Words lines={ask.lines} />
          </DialogHeader>
          {/* Only the list scrolls, so the question and the buttons are always in view. */}
          <div
            role="group"
            aria-label="What the bot trades then"
            tabIndex={0}
            className="grid min-h-0 content-start gap-4 overflow-y-auto rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {botNow !== undefined && <TradesNow plan={botNow.control.plan} />}
            {ask.together && (
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 rounded-xl border bg-card p-4">
                <p className="font-medium">All of them in one account</p>
                <KScorePair
                  scores={ask.together.scores}
                  unscored="No scores yet"
                />
              </div>
            )}
            <PickedStrategies plan={ask.plan} scores={ask.scores} />
          </div>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            {other}
            <Button disabled={isBusy} onClick={onYes} className="touch-target">
              {isBusy ? ask.sending : ask.yes}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}
