"use client"

/**
 * The setups of `BEST_SETUPS` that a bot can trade, for the Strategies page: a row each
 * with the K scores of its nightly test, which opens to what is in it and one button. On
 * paper the button starts the bot over on the setup, with the money and the limits of a
 * first start. With real money it gives the bot the strategies and nothing else.
 * `setup-words.ts` says what it says and which one stands first.
 */
import { Badge } from "@ktrader/ui/components/badge"
import { Button } from "@ktrader/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Explain } from "@ktrader/ui/kit/explain"
import { cn } from "@ktrader/ui/lib/utils"
import { ChevronDownIcon } from "lucide-react"
import * as React from "react"

import type { ScoreBook } from "@/app/strategies/picked"
import { ConfirmStrategies } from "@/components/strategies/confirm"
import { KScorePair, KScoresView } from "@/components/strategy-results/k-scores"

import { type SendCommand, useSend } from "./actions"
import { madeFor } from "./plan-set"
import {
  SETUP_BUTTONS,
  type SetupButton,
  type SetupChoice,
  type SetupWords,
} from "./setup-words"
import type { BotSide } from "./side"
import type { Sent } from "./store"

function Setup({
  choice: { name, note, strategies, scores, scoresLine, waits, has },
  button,
  lines,
  replaces,
  isFirst,
  isSending,
  onPress,
}: {
  choice: SetupChoice
  button: SetupButton
  /** What the button does, a sentence each. */
  lines: readonly string[]
  /** What the button takes the place of. */
  replaces: string | null
  isFirst: boolean
  /** "this" while this very setup is on its way, "other" while another command is. */
  isSending: "this" | "other" | null
  /** Null where the bot is too old for it. */
  onPress: (() => void) | null
}) {
  return (
    <li>
      <Collapsible>
        <CollapsibleTrigger className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 py-3.5 text-left hover:bg-muted/40 md:grid-cols-[minmax(0,1fr)_auto_auto]">
          <span className="grid min-w-0 gap-1">
            <span className="font-semibold text-pretty">{name}</span>
            {has !== null && (
              <Badge variant="outline" className="w-fit">
                {has}
              </Badge>
            )}
          </span>
          <KScorePair scores={scores} unscored="No scores yet" />
          <ChevronDownIcon
            aria-hidden="true"
            className="mt-1 size-4 text-muted-foreground transition-transform group-data-panel-open:rotate-180"
          />
        </CollapsibleTrigger>
        {/* Kept in the page, so that a search in the browser finds what is in a setup. */}
        <CollapsibleContent keepMounted className="pb-4">
          <div className="grid gap-5 rounded-xl border bg-card p-4 md:p-6">
            <p className="max-w-[75ch] text-ui">{note}</p>
            <ul className="grid max-w-[75ch] list-disc gap-1 pl-5 text-ui">
              {strategies.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {scores !== null && <KScoresView scores={scores} />}
            <p className="max-w-[75ch] text-ui">{scoresLine}</p>
            {waits !== null && <p className="max-w-[75ch] text-ui">{waits}</p>}
            {has === null && (
              <div className="grid max-w-[75ch] gap-3 border-t pt-5 text-ui">
                <div className="flex items-center gap-1.5">
                  {onPress !== null && (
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
                  <Explain about={button.does} isLong>
                    <ul className="grid list-disc gap-1.5 pl-5">
                      {lines.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </Explain>
                </div>
                {replaces !== null && <p>{replaces}</p>}
              </div>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/** Marks the setup that the bot has, and says why there is none where it can take none. */
export function BestSetup({
  side,
  words,
  scores,
  onCommand,
}: {
  side: BotSide
  /** Null when there is nothing to offer (`setupWords`). */
  words: SetupWords | null
  /** Of each strategy by itself, for the question before a setup goes to the bot. */
  scores: ScoreBook
  onCommand: SendCommand
}) {
  const [done, setDone] = React.useState<string | null>(null)
  // As it was pressed. The page reads on, and the question must not change under a finger.
  const [pressed, setPressed] = React.useState<
    (SetupChoice & Pick<Sent, "botNow">) | null
  >(null)
  const [isAsking, setAsking] = React.useState(false)
  const { isSending, problem, send, forget } = useSend(onCommand, (sent) => {
    setAsking(false)
    setDone(sent.text)
  })
  const button = SETUP_BUTTONS[side]
  return (
    <div className="grid gap-3">
      <p
        aria-live="polite"
        className={cn("text-ui font-medium", done === null && "sr-only")}
      >
        {done}
      </p>
      {words === null ? (
        <EmptyState
          size="small"
          title="No setup for this bot now"
          description="The Bot page says what the bot was told last."
        />
      ) : (
        <>
          <ul className="divide-y border-y">
            {words.choices.map((choice, at) => (
              <Setup
                key={choice.name}
                choice={choice}
                button={button}
                lines={words.lines}
                replaces={words.replaces}
                isFirst={at === 0}
                isSending={
                  !isSending
                    ? null
                    : pressed?.name === choice.name
                      ? "this"
                      : "other"
                }
                onPress={
                  words.canTrade
                    ? () => {
                        setDone(null)
                        forget()
                        setPressed(choice)
                        setAsking(true)
                      }
                    : null
                }
              />
            ))}
          </ul>
          <ConfirmStrategies
            ask={
              pressed && {
                title: button.asks,
                lines: [words.replaces ?? words.lines[0] ?? pressed.note],
                plan: pressed.plan,
                scores,
                together: pressed,
                yes: button.text,
                sending: button.sending,
              }
            }
            botNow={pressed?.botNow}
            isOpen={isAsking}
            isBusy={isSending}
            problem={problem}
            close={() => setAsking(false)}
            onYes={() => {
              if (pressed === null) return
              void send(pressed.command).then(({ botNow }) => {
                if (botNow === undefined) return
                const command = madeFor(pressed.command, botNow.control.plan)
                setPressed({ ...pressed, command, botNow })
              })
            }}
          />
          {words.newer !== null && (
            <p className="max-w-[75ch] text-ui font-medium">{words.newer}</p>
          )}
        </>
      )}
    </div>
  )
}
