"use client"

import { Button } from "@ktrader/ui/components/button"
import * as React from "react"

import type { VersionBot } from "@/app/bots/api"
import { makeBots, planOfAll, stillMissing } from "@/app/bots/each-version"
import { usePicks } from "@/app/strategies/use-picks"
import { ConfirmStrategies } from "@/components/strategies/confirm"

import type { ChangeList } from "./change"

const botWords = (count: number): string =>
  count === 1 ? "1 paper bot" : `${count} paper bots`

/** Makes and starts the paper bots that are missing, one for each strategy version (`BotsView.toMake`), one after the other. */
export function EachVersion({
  toMake,
  onChange,
  onEnd,
}: {
  toMake: readonly VersionBot[] | null
  onChange: ChangeList
  /** The list is another one now. Why a bot that was made does not trade yet, as a sentence, or null. */
  onEnd: (notYet: string | null) => void
}) {
  // What the question is about. After a failure it is what is left.
  const [asked, setAsked] = React.useState<readonly VersionBot[]>([])
  const [isOpen, setOpen] = React.useState(false)
  /** Which one is being made, counted from 1. Null while none is. */
  const [at, setAt] = React.useState<number | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)
  const { scores } = usePicks(isOpen)

  // While they are made the question stays as it was pressed. Else the newest list says what is missing.
  const left = at === null ? stillMissing(asked, toMake) : asked
  if (isOpen && left.length === 0) setOpen(false)
  // The last ones stay while the dialog closes.
  const shown = left.length > 0 ? left : asked

  async function makeAll(): Promise<void> {
    setProblem(null)
    setAsked(left)
    const made = await makeBots(left, onChange, setAt)
    setAt(null)
    if (made.problem === null) setOpen(false)
    else setAsked(made.left)
    setProblem(made.problem)
    onEnd(made.notYet)
  }

  return (
    <>
      {toMake !== null && toMake.length > 0 && (
        <Button
          variant="outline"
          onClick={() => {
            setProblem(null)
            setAsked(toMake)
            setOpen(true)
          }}
          className="touch-target"
        >
          Make {botWords(toMake.length)}
        </Button>
      )}
      <ConfirmStrategies
        ask={
          shown.length === 0
            ? null
            : {
                title: `Make ${botWords(shown.length)}?`,
                lines: [
                  "Each one trades one version of a strategy with practice money of its own, on every contract type listed with it here. They start at once.",
                ],
                plan: planOfAll(shown),
                scores,
                yes: "Make and start",
                sending: `Making ${at ?? 1} of ${shown.length}`,
              }
        }
        isOpen={isOpen}
        isBusy={at !== null}
        problem={problem}
        close={() => setOpen(false)}
        onYes={() => void makeAll()}
      />
    </>
  )
}
