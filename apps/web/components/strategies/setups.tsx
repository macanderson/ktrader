"use client"

import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { useRouter } from "next/navigation"
import * as React from "react"

import type { BotReading, SetupTests } from "@/app/bot/api"
import { BestSetup } from "@/app/bot/best-setup"
import { setupWords } from "@/app/bot/setup-words"
import { setupsWithout } from "@/app/bot/setups"
import { type BotSide, SIDES } from "@/app/bot/side"
import { sendTo } from "@/app/strategies/actions"
import type { ScoreBook } from "@/app/strategies/picked"
import { newestOf, useReading } from "@/app/strategies/use-reading"

/** Strategies that were tested together in one account, and that a bot takes over with one press. */
export function Setups({
  readings,
  tests,
  gone,
  scores,
}: {
  readings: Record<BotSide, BotReading | null>
  tests: SetupTests | null
  /** What the owner deleted, by `bodyHash`: no setup with it is shown. */
  gone: readonly string[]
  /** Of each strategy by itself. */
  scores: ScoreBook
}) {
  const router = useRouter()
  const [side, setSide] = React.useState<BotSide>("paper")
  // What a refusal said of the bot. The question names what the next press replaces, so it follows at once.
  const [told, setTold] = React.useState<BotReading | null>(null)
  const reading = newestOf(
    useReading(readings, side),
    told?.side === side ? told : null
  )
  const words =
    reading &&
    setupWords(reading, reading.now, tests, setupsWithout(gone, reading.status))
  return (
    <Panel
      title="Setups"
      explain={`${words?.description ?? "The strategies that did best in our tests"}. They share one account, and were tested in it together.`}
      action={
        <Segmented
          label="For which bot"
          segments={[...SIDES]}
          value={side}
          onChange={setSide}
        />
      }
    >
      {reading === null ? (
        <EmptyState
          size="small"
          title="This bot could not be read"
          description="The page tries again every few seconds."
        />
      ) : (
        <BestSetup
          key={side}
          side={side}
          words={words}
          scores={scores}
          onCommand={async (command) => {
            const sent = await sendTo(side, command)
            if (sent.botNow !== undefined) setTold(sent.botNow)
            if (sent.ok || sent.botNow !== undefined) router.refresh()
            return sent
          }}
        />
      )}
    </Panel>
  )
}
