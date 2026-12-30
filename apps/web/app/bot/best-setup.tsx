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

import { KScoreCell, KScoresView } from "@/components/strategy-results/k-scores"

import { Problem, type SendCommand, useSend } from "./actions"
import {
  SETUP_BUTTONS,
  type SetupButton,
  type SetupChoice,
  type SetupWords,
} from "./setup-words"
import type { BotSide } from "./side"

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
        <CollapsibleTrigger className="group grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-x-4 py-3.5 text-left hover:bg-muted/40 md:grid-cols-[minmax(0,1fr)_auto_7rem_auto]">
          <span className="grid min-w-0 gap-1">
            <span className="font-semibold text-pretty">{name}</span>
            {has !== null && (
              <Badge variant="outline" className="w-fit">
                {has}
              </Badge>
            )}
          </span>
          {scores !== null ? (
            <>
              <KScoreCell of="profit" value={scores.profit} />
              <span className="hidden md:block">
                <KScoreCell of="safety" value={scores.safety} />
              </span>
            </>
          ) : (
            <span className="text-right text-ui text-muted-foreground md:col-span-2">
              No scores yet
            </span>
          )}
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
  onCommand,
}: {
  side: BotSide
  /** Null when there is nothing to offer (`setupWords`). */
  words: SetupWords | null
  onCommand: SendCommand
}) {
  const [done, setDone] = React.useState<string | null>(null)
  const [pressed, setPressed] = React.useState<string | null>(null)
  const { isSending, problem, send } = useSend(onCommand, (sent) =>
    setDone(sent.text)
  )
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
                  !isSending ? null : pressed === choice.name ? "this" : "other"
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
          {words.newer !== null && (
            <p className="max-w-[75ch] text-ui font-medium">{words.newer}</p>
          )}
        </>
      )}
    </div>
  )
}
