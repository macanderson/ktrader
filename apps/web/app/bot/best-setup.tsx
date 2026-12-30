"use client"

/**
 * "Our best setup" on the paper side of the Bot page: the setups of `BEST_SETUPS` that
 * the bot can trade, each with one button that starts the bot over on it (`start_over`),
 * with the money and the limits of a first start. `setup-words.ts` says what it says.
 */
import { versionOf } from "@ktrader/core/strategy/catalog"
import { Button } from "@ktrader/ui/components/button"
import { Panel } from "@ktrader/ui/kit/panel"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { ScoresOfVersion } from "@/components/strategy-results/scores-of-version"

import { Problem, type SendCommand, useSend } from "./actions"
import type { BotReading } from "./api"
import { type SetupChoice, setupWords, START } from "./setup-words"

/** One setup with its button. The scores of several strategies in one account belong below their lines too. */
function Setup({
  choice: { name, note, legs, strategies, waits, isOn },
  isFirst,
  isSending,
  onStart,
}: {
  choice: SetupChoice
  isFirst: boolean
  /** "this" while this very setup is on its way, "other" while another command is. */
  isSending: "this" | "other" | null
  /** Null where the bot cannot read what the button writes. */
  onStart: (() => void) | null
}) {
  const [only, ...others] = legs
  const version = only && others.length === 0 ? versionOf(only.rule) : null
  return (
    <li className="grid gap-3 py-5 first:pt-0">
      <div className="grid max-w-[75ch] gap-1">
        <p className="font-semibold">{name}</p>
        <p className="text-ui text-muted-foreground">{note}</p>
      </div>
      <ul className="grid max-w-[75ch] list-disc gap-1 pl-5 text-ui">
        {strategies.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {version !== null && <ScoresOfVersion version={version} />}
      {waits !== null && <p className="max-w-[75ch] text-ui">{waits}</p>}
      {isOn && <p className="text-ui font-medium">The bot is on with this.</p>}
      {!isOn && onStart !== null && (
        <Button
          variant={isFirst ? "default" : "outline"}
          disabled={isSending !== null}
          aria-label={`Start over with ${START} on ${name}`}
          onClick={onStart}
          className="w-fit touch-target"
        >
          {isSending === "this" ? "Starting over" : `Start over with ${START}`}
        </Button>
      )}
    </li>
  )
}

/**
 * The card stands on top of the page while the bot runs none of the setups. Once it runs
 * one, the card stands under "Setup" instead, where the others stay in reach.
 */
export function BestSetup({
  reading,
  now,
  place,
  onCommand,
}: {
  reading: BotReading
  now: number
  place: "top" | "setup"
  onCommand: SendCommand
}) {
  const [done, setDone] = React.useState<string | null>(null)
  const [pressed, setPressed] = React.useState<string | null>(null)
  const { isSending, problem, send } = useSend(onCommand, (sent) =>
    setDone(sent.text)
  )
  if (reading.side !== "paper") return null
  const words = setupWords(reading, now)
  const runsOne = words?.choices.some(({ isOn }) => isOn) ?? false
  return (
    <>
      <p
        aria-live="polite"
        className={cn("text-ui font-medium", done === null && "sr-only")}
      >
        {done}
      </p>
      {words !== null && runsOne === (place === "setup") && (
        <Panel
          title="Our best setup"
          description="The strategies that did best in our tests, with all of their settings"
        >
          <div className="grid gap-5 rounded-xl border bg-card p-5 md:p-7">
            <ul className="grid divide-y">
              {words.choices.map((choice, at) => (
                <Setup
                  key={choice.name}
                  choice={choice}
                  isFirst={at === 0}
                  isSending={
                    !isSending
                      ? null
                      : pressed === choice.name
                        ? "this"
                        : "other"
                  }
                  onStart={
                    words.canStart
                      ? () => {
                          setDone(null)
                          setPressed(choice.name)
                          void send(choice.command)
                        }
                      : null
                  }
                />
              ))}
            </ul>
            <Problem problem={problem} />
            <div className="grid max-w-[75ch] gap-1 text-ui">
              <p className="font-medium">What a start does</p>
              <ul className="grid list-disc gap-1 pl-5">
                {words.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
            {words.newer !== null && (
              <p className="max-w-[75ch] text-ui font-medium">{words.newer}</p>
            )}
          </div>
        </Panel>
      )}
    </>
  )
}
