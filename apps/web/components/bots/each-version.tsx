"use client"

import { Button } from "@ktrader/ui/components/button"
import * as React from "react"

import type { VersionBot } from "@/app/bots/api"
import { planOfAll } from "@/app/bots/each-version"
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
  toMake: readonly VersionBot[]
  onChange: ChangeList
  /** The list is another one now. Why a bot that was made does not trade yet, as a sentence, or null. */
  onEnd: (notYet: string | null) => void
}) {
  // What was asked about stays while the list below is read again. After a failure it is what is left.
  const [asked, setAsked] = React.useState<readonly VersionBot[]>([])
  const [isOpen, setOpen] = React.useState(false)
  /** Which one is being made, counted from 1. Null while none is. */
  const [at, setAt] = React.useState<number | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)
  const { scores } = usePicks(isOpen)

  async function makeAll(): Promise<void> {
    setProblem(null)
    for (const [index, { change }] of asked.entries()) {
      setAt(index + 1)
      const changed = await onChange(change)
      const notYet = changed.ok ? changed.value.problem : null
      if (changed.ok && notYet === null) continue
      // What stopped this one would stop the next one too.
      setAt(null)
      if (changed.ok) setOpen(false)
      else {
        setAsked(asked.slice(index))
        setProblem(changed.text)
      }
      onEnd(notYet)
      return
    }
    setAt(null)
    setOpen(false)
    onEnd(null)
  }

  return (
    <>
      {toMake.length > 0 && (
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
          asked.length === 0
            ? null
            : {
                title: `Make ${botWords(asked.length)}?`,
                lines: [
                  "Each one trades one version of a strategy with practice money of its own, on all of the contracts below that stand with it. They start at once.",
                ],
                plan: planOfAll(asked),
                scores,
                yes: "Make and start",
                sending: `Making ${at ?? 1} of ${asked.length}`,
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
