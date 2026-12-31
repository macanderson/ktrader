"use client"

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
import {
  elsewhereWords,
  headline,
  MODE_WORDS,
  MOVE_CASH_URL,
  type Reported,
  updateCommand,
} from "@/app/bot/words"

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
  const { capital } = status
  // The bot's books hold its part of the account alone (`bots/capital.ts` in the core).
  const sharesOut = capital && capital.of < capital.whole ? capital : null
  return (
    <section
      aria-label="Bot status"
      className={cn(
        "grid gap-4 rounded-xl border bg-card p-4 md:p-6",
        trouble && "border-down-mark/50"
      )}
    >
      {/* A phone shows the open trades below this without scrolling, so it gets the numbers alone. */}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="grid min-w-0 gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <p className="flex items-center gap-2.5 text-2xl headline leading-none">
              <FeedDot state={dot} className="size-3 border-[3px]" />
              {word}
            </p>
            <Badge
              variant="outline"
              className={cn(
                // The switch right above says the same.
                "max-sm:sr-only",
                status.mode === "live" && "border-warn bg-warn-wash text-warn"
              )}
            >
              {MODE_WORDS[status.mode]}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            Last heard {ago(Math.max(0, now - status.heartbeatTs))}
          </p>
        </div>
        <BotActions reading={reading} now={now} onCommand={onCommand} />
      </div>
      {(stop !== null || lines.length > 0) && (
        <div className="grid max-w-[75ch] gap-1.5 text-ui text-soft">
          {stop !== null && <ReasonText about="stop" reason={stop} />}
          {lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
      {/* What the run made is in its own tab. One row on a phone, so that it is seen without scrolling. */}
      <StatRow className="grid-cols-3 gap-x-3 border-t pt-3.5 sm:gap-x-5">
        <StatTile
          size="compact"
          label="Today"
          value={signedPaidDollars(status.pnlToday)}
          direction={directionOf(status.pnlToday)}
          note={
            limits.maxDailyLoss !== null &&
            aside(`Stops at −${dollars(limits.maxDailyLoss)}`)
          }
        />
        <StatTile
          size="compact"
          label="At risk"
          value={paidDollars(status.atRisk)}
          note={
            limits.maxOpenLoss !== null &&
            aside(`Of ${dollars(limits.maxOpenLoss)} allowed`)
          }
        />
        <StatTile
          size="compact"
          label={sharesOut ? "Its share" : "Account"}
          value={dollars(accountValue(status.cash, status.positions))}
          note={aside(
            sharesOut
              ? `Of ${dollars(sharesOut.all)} at Kalshi`
              : `${dollars(status.cash)} in cash`
          )}
        />
      </StatRow>
      {elsewhere !== null && (
        <p className="border-t pt-4 text-ui text-soft">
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

/** What stands under a number where there is room. On a phone it is read out only: the settings and the history show it too. */
const aside = (words: string) => <span className="max-sm:sr-only">{words}</span>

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
