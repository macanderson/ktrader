"use client"

import { runPnl } from "@ktrader/core/bot"
import { accountValue } from "@ktrader/core/money"
import { Badge } from "@ktrader/ui/components/badge"
import { CroppedMark } from "@ktrader/ui/kit/brand"
import { directionOf } from "@ktrader/ui/kit/direction"
import { FeedDot } from "@ktrader/ui/kit/feed-badge"
import { ReasonText } from "@ktrader/ui/kit/reason-text"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { ago, dollars } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { BotActions, type SendCommand } from "@/app/bot/actions"
import type { BotReading } from "@/app/bot/api"
import { paidDollars, signedPaidDollars } from "@/app/bot/small-money"
import { nightFacts } from "@/app/bot/night-words"
import { paperRunOf } from "@/app/bot/reading"
import {
  elsewhereWords,
  headline,
  MODE_WORDS,
  MOVE_CASH_URL,
  priceWords,
  type Reported,
  runFeesWords,
  updateCommand,
  watchWords,
} from "@/app/bot/words"
import { ContractTiles } from "@/components/views/bot-live"

export function Status({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  const { status, control } = reading
  if (!status)
    return (
      <section
        aria-label="Bot status"
        className="relative isolate grid gap-7 overflow-hidden rounded-xl border bg-card p-5 md:p-7"
      >
        <CroppedMark className="-top-[42%] -right-[8%] h-[180%] text-muted" />
        <div>
          <Badge variant="outline" className="h-6 px-2.5">
            {MODE_WORDS[control.mode]}
          </Badge>
          <p className="mt-5 flex items-center gap-4 text-[clamp(2.25rem,8vw,3.5rem)] headline leading-none">
            <FeedDot state="connecting" className="size-4 border-[3px]" />
            No bot yet
          </p>
          <div className="mt-5 grid max-w-[62ch] gap-2 text-soft">
            <p>{noStatusWords(reading)}</p>
            {reading.side === "real" ? (
              <RealMoneySteps commit={reading.commit} />
            ) : (
              <p>
                <code className="font-mono text-ui">docs/bot-on-aws.md</code>{" "}
                puts it on a server. On your own computer, start it with{" "}
                <code className="font-mono text-ui">
                  pnpm --filter bot start
                </code>
                . It needs the same file storage as this app. Then it shows up
                here within half a minute.
              </p>
            )}
            {!reading.permission.ok && control.revision > 0 && (
              <p>{reading.permission.reason}</p>
            )}
          </div>
        </div>
        <BotActions reading={reading} now={now} onCommand={onCommand} />
      </section>
    )
  const reported: Reported = { ...reading, status }
  const { word, dot, trouble, stop, lines } = headline(reported, now)
  const { limits } = status
  const elsewhere = elsewhereWords(status)
  const run = paperRunOf(reading)
  const facts = [
    `Last heard ${ago(Math.max(0, now - status.heartbeatTs))}`,
    priceWords(status, now),
    ...watchWords(status, now),
    ...nightFacts(status, now),
    run === null ? null : "On the paper run",
  ].filter((fact) => fact !== null)
  return (
    <section
      aria-label="Bot status"
      className={cn(
        "relative isolate grid gap-6 overflow-hidden rounded-xl border bg-card p-5 md:p-6",
        trouble && "border-down-mark/50"
      )}
    >
      <CroppedMark className="-top-[42%] -right-[8%] h-[180%] text-muted" />
      <div className="grid gap-x-10 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div className="grid min-w-0 content-start gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="flex items-center gap-3 text-3xl headline leading-none">
              <FeedDot state={dot} className="size-3.5 border-[3px]" />
              {word}
            </p>
            <Badge
              variant="outline"
              className={cn(
                "h-6 px-2.5",
                status.mode === "live" && "border-warn bg-warn-wash text-warn"
              )}
            >
              {MODE_WORDS[status.mode]}
            </Badge>
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-ui text-muted-foreground tabular-nums">
            {facts.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
          <div className="grid max-w-[62ch] gap-2 text-soft">
            {stop !== null && <ReasonText about="stop" reason={stop} />}
            {lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </div>
        <BotActions reading={reading} now={now} onCommand={onCommand} />
      </div>
      <div className="border-t pt-5">
        <ContractTiles now={now} />
      </div>
      <StatRow className="border-t pt-5">
        <StatTile
          label="Today"
          value={signedPaidDollars(status.pnlToday)}
          direction={directionOf(status.pnlToday)}
          note={
            limits.maxDailyLoss === null
              ? "No limit on a day's loss"
              : `Stops for the day after losing ${dollars(limits.maxDailyLoss)}`
          }
        />
        <StatTile
          label="This run"
          value={signedPaidDollars(runPnl(status))}
          direction={directionOf(runPnl(status))}
          note={runFeesWords(status)}
        />
        <StatTile
          label="At risk"
          value={paidDollars(status.atRisk)}
          note={
            limits.maxOpenLoss === null
              ? "No limit"
              : `Of ${dollars(limits.maxOpenLoss)} allowed`
          }
        />
        <StatTile
          label="Account value"
          value={dollars(accountValue(status.cash, status.positions))}
          note={`${reading.side === "real" ? "Cash at Kalshi" : "Cash"} ${dollars(status.cash)}`}
        />
      </StatRow>
      {elsewhere !== null && (
        <p className="border-t pt-5 text-soft">
          {elsewhere}{" "}
          <a
            href={MOVE_CASH_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium underline underline-offset-4 hover:text-foreground"
          >
            Move it on Kalshi
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </p>
      )}
    </section>
  )
}

/** Why there is no status to show. */
function noStatusWords({ side, statusUnreachable }: BotReading): string {
  if (statusUnreachable)
    return "File storage did not answer, so the bot's status could not be read."
  return side === "real"
    ? "No bot has reported for real money yet. One that shows up on the paper side only is an older version."
    : "No bot has written a status to file storage yet. The bot is a separate program."
}

/** What the owner does once, on Kalshi and on the bot's server, before the bot can trade real money. */
function RealMoneySteps({ commit }: { commit: string | null }) {
  return (
    <ol className="grid list-decimal gap-2 pl-5">
      <li>
        The bot trades with the Kalshi key that is stored on its server. If
        there is none yet,{" "}
        <code className="font-mono text-ui">docs/bot-on-aws.md</code> says how
        to store it.
      </li>
      <li>
        Bring the bot up to date on its server:{" "}
        <code className="font-mono text-ui wrap-anywhere select-all">
          {updateCommand(commit)}
        </code>
      </li>
      <li>Come back here. The bot shows up within half a minute.</li>
    </ol>
  )
}
