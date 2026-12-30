"use client"

/**
 * "Our best setup" on the Bot page: the setups of `BEST_SETUPS` that the bot can trade,
 * each with the K scores of its nightly test and one button. On paper the button starts
 * the bot over on the setup, with the money and the limits of a first start. With real
 * money it gives the bot the strategies and nothing else. `setup-words.ts` says what it
 * says and which one stands first.
 */
import { Button } from "@ktrader/ui/components/button"
import { Panel } from "@ktrader/ui/kit/panel"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { KScoresView } from "@/components/strategy-results/k-scores"

import { Problem, type SendCommand, useSend } from "./actions"
import type { BotReading, SetupTests } from "./api"
import {
  SETUP_BUTTONS,
  type SetupButton,
  type SetupChoice,
  setupWords,
} from "./setup-words"

/** One setup with its scores and its button. */
function Setup({
  choice: { name, note, strategies, scores, scoresLine, waits, has },
  button,
  isFirst,
  isSending,
  onPress,
}: {
  choice: SetupChoice
  button: SetupButton
  isFirst: boolean
  /** "this" while this very setup is on its way, "other" while another command is. */
  isSending: "this" | "other" | null
  /** Null where the bot is too old for it. */
  onPress: (() => void) | null
}) {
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
      {scores !== null && <KScoresView scores={scores} />}
      <p className="max-w-[75ch] text-ui">{scoresLine}</p>
      {waits !== null && <p className="max-w-[75ch] text-ui">{waits}</p>}
      {has !== null && <p className="text-ui font-medium">{has}</p>}
      {has === null && onPress !== null && (
        <Button
          variant={isFirst ? "default" : "outline"}
          disabled={isSending !== null}
          aria-label={button.label(name)}
          onClick={onPress}
          className="w-fit touch-target"
        >
          {isSending === "this" ? button.sending : button.text}
        </Button>
      )}
    </li>
  )
}

/**
 * The card stands on top of the page while the bot has none of the setups. Once it has
 * one, the card stands under "Setup" instead, where the others stay in reach.
 */
export function BestSetup({
  reading,
  tests,
  now,
  place,
  onCommand,
}: {
  reading: BotReading
  /** Null when they could not be read. */
  tests: SetupTests | null
  now: number
  place: "top" | "setup"
  onCommand: SendCommand
}) {
  const [done, setDone] = React.useState<string | null>(null)
  const [pressed, setPressed] = React.useState<string | null>(null)
  const { isSending, problem, send } = useSend(onCommand, (sent) =>
    setDone(sent.text)
  )
  const button = SETUP_BUTTONS[reading.side]
  const words = setupWords(reading, now, tests)
  const hasOne = words?.choices.some(({ has }) => has !== null) ?? false
  return (
    <>
      <p
        aria-live="polite"
        className={cn("text-ui font-medium", done === null && "sr-only")}
      >
        {done}
      </p>
      {words !== null && hasOne === (place === "setup") && (
        <Panel title="Our best setup" description={words.description}>
          <div className="grid gap-5 rounded-xl border bg-card p-5 md:p-7">
            <ul className="grid divide-y">
              {words.choices.map((choice, at) => (
                <Setup
                  key={choice.name}
                  choice={choice}
                  button={button}
                  isFirst={at === 0}
                  isSending={
                    !isSending
                      ? null
                      : pressed === choice.name
                        ? "this"
                        : "other"
                  }
                  onPress={
                    words.canTrade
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
              <p className="font-medium">{button.does}</p>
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
