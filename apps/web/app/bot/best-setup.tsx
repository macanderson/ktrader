"use client"

/**
 * "Our best setup" on the paper side of the Bot page: the strategy that did best in the
 * tests (`BEST_VERSIONS`) with the money and the limits of a first start, and one button
 * that starts the bot over with all of it (`start_over`).
 */
import { versionName } from "@ktrader/core/strategy/catalog"
import { Button } from "@ktrader/ui/components/button"
import { Panel } from "@ktrader/ui/kit/panel"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { ScoresOfVersion } from "@/components/strategy-results/scores-of-version"

import { Problem, type SendCommand, useSend } from "./actions"
import type { BotReading } from "./api"
import { setupWords, START } from "./setup-words"

export function BestSetup({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  const [done, setDone] = React.useState<string | null>(null)
  const { isSending, problem, send } = useSend(onCommand, (sent) =>
    setDone(sent.text)
  )
  if (reading.side !== "paper") return null
  const words = setupWords(reading, now)
  return (
    <>
      <p
        aria-live="polite"
        className={cn("text-ui font-medium", done === null && "sr-only")}
      >
        {done}
      </p>
      {words !== null && (
        <Panel
          title="Our best setup"
          description="The strategy that did best in our tests, with all of its settings"
        >
          <div className="grid gap-4 rounded-xl border bg-card p-5 md:p-7">
            <div className="grid max-w-[75ch] gap-1">
              <p className="font-semibold">{versionName(words.version)}</p>
              <p className="text-ui text-muted-foreground">
                {words.version.note}
              </p>
            </div>
            <ScoresOfVersion version={words.version} />
            <ul className="grid max-w-[75ch] list-disc gap-1 pl-5 text-ui">
              {words.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {words.newer !== null && (
              <p className="max-w-[75ch] text-ui font-medium">{words.newer}</p>
            )}
            {words.canStart && (
              <Button
                disabled={isSending}
                onClick={() => {
                  setDone(null)
                  void send({
                    kind: "start_over",
                    strategy: `version:${words.version.id}`,
                  })
                }}
                className="w-fit touch-target"
              >
                {isSending
                  ? "Starting over"
                  : `Start over with ${START} on this strategy`}
              </Button>
            )}
            <Problem problem={problem} />
          </div>
        </Panel>
      )}
    </>
  )
}
