"use client"

import { type BotSide, defaultPlan, type Micros } from "@ktrader/core"
import { callNow, ruleNow, type WaitNow } from "@ktrader/core/call-now"
import { contractUrl } from "@ktrader/kalshi/links"
import { DIRECTION_TEXT, DirectionMark } from "@ktrader/ui/kit/direction"
import {
  cents,
  dollars,
  odds,
  signedCents,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { sideWord } from "@ktrader/ui/lib/words"
import Link from "next/link"
import * as React from "react"

import type { Accounts, AccountTotal } from "@/app/bot/api"
import { readAccounts } from "@/app/bot/client"
import { ASK_EVERY_MS } from "@/app/bot/store"
import { sidePath } from "@/app/bot/side"
import { useHeldDesk, useIsPractice } from "@/lib/live"
import { ownerFetch } from "@/lib/owner/leave"
import { createPoll, pageSeen } from "@/lib/poll"

/** How long a call stays before the next one replaces it. */
const CALL_EVERY_MS = 3_000

/**
 * What both accounts are worth, and before that, where the page is about it, Bitcoin's open
 * 15-minute contract in a few words: which result is more likely, and whether the bot's rule
 * would buy now.
 */
export function CallAndTotals({
  hasCall,
  className,
}: {
  hasCall: boolean
  className?: string
}) {
  const isPractice = useIsPractice()
  if (isPractice === null)
    return (
      <CallAndTotalsRow
        accounts={null}
        hasCall={hasCall}
        className={className}
      />
    )
  // Practice runs without a server, and its prices have nothing to do with the accounts.
  return isPractice ? (
    hasCall && (
      <Row className={className}>
        <CallInBar signal={null} />
      </Row>
    )
  ) : (
    <Asking hasCall={hasCall} className={className} />
  )
}

function Asking({
  hasCall,
  className,
}: {
  hasCall: boolean
  className?: string
}) {
  const [poll] = React.useState(() =>
    createPoll({
      ask: () => readAccounts(ownerFetch),
      everyMs: ASK_EVERY_MS,
      ...pageSeen,
    })
  )
  const { value, problem } = React.useSyncExternalStore(
    poll.subscribe,
    poll.get,
    poll.get
  )
  React.useEffect(() => poll.start(), [poll])
  return (
    <CallAndTotalsRow
      accounts={value}
      isOld={problem !== null}
      hasCall={hasCall}
      className={className}
    />
  )
}

/** The same with accounts that are already there, for samples. */
export function CallAndTotalsRow({
  accounts,
  hasCall,
  isOld = false,
  className,
}: {
  /** Null until they have been read. */
  accounts: Accounts | null
  hasCall: boolean
  /** They could not be read again just now. */
  isOld?: boolean
  className?: string
}) {
  return (
    <Row className={className}>
      {hasCall && <CallInBar signal={accounts?.signal ?? null} />}
      <ul
        aria-label="Accounts"
        className="ml-auto flex items-center gap-2.5 sm:gap-4 xl:ml-0"
      >
        {TOTALS.map(({ side, label, name }) => (
          <li key={side}>
            <Total
              side={side}
              label={label}
              name={name}
              account={accounts?.[side] ?? null}
              isOld={isOld}
            />
          </li>
        ))}
      </ul>
    </Row>
  )
}

const Row = ({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) => (
  <div
    className={cn(
      "flex items-center gap-x-2.5 whitespace-nowrap sm:gap-x-4 xl:gap-x-5",
      className
    )}
  >
    {children}
  </div>
)

const TOTALS: readonly { side: BotSide; label: string; name: string }[] = [
  { side: "real", label: "Real", name: "Real-money account" },
  { side: "paper", label: "Paper", name: "Paper account" },
]

function Total({
  side,
  label,
  name,
  account,
  isOld,
}: {
  side: BotSide
  label: string
  name: string
  account: AccountTotal | null
  isOld: boolean
}) {
  const total = account?.total ?? null
  const heardTs = account && (account.isOld || isOld) ? account.ts : null
  return (
    <Link
      href={sidePath(side)}
      className="flex items-center gap-1 touch-target hover:underline"
    >
      <span aria-hidden="true" className="text-muted-foreground">
        {label}
      </span>
      <span className="sr-only">{name}</span>
      {total === null ? (
        <>
          <span aria-hidden="true" className="text-muted-foreground">
            –
          </span>
          <span className="sr-only">not known yet</span>
        </>
      ) : (
        <span
          className={cn(
            "font-semibold tabular-nums",
            heardTs !== null && "font-normal text-muted-foreground"
          )}
        >
          <Dollars amount={total} />
        </span>
      )}
      {total !== null && heardTs !== null && (
        <span className="text-muted-foreground max-sm:sr-only">
          at {timeOfDay(heardTs)}
        </span>
      )}
    </Link>
  )
}

/** The narrowest phones have no room for the cents. They are still read out. */
function Dollars({ amount }: { amount: Micros }) {
  const [whole, rest] = dollars(amount).split(".")
  return (
    <>
      {whole}
      <span className="max-[25rem]:sr-only">.{rest}</span>
    </>
  )
}

/** Ends the sentence "No buy: …". */
const WAIT_WORDS: Record<WaitNow, string> = {
  early: "it is too early",
  late: "it is too late",
  news: "news is near",
  spread: "the spread is wide",
  hours: "the rule rests at this hour",
  "not open": "the contract is closed",
  "no price": "no fresh price",
  "no odds": "no odds yet",
  "no signal": "the price is fair",
  "large edge": "the edge is too large for this rule",
  price: "the price is out of range",
}

function CallInBar({ signal }: { signal: Accounts["signal"] | null }) {
  const desk = useHeldDesk(CALL_EVERY_MS)
  // Nothing has been heard yet, or live prices cannot run here.
  if (desk === null)
    return (
      <p className="whitespace-nowrap text-muted-foreground">No odds yet</p>
    )
  if (!desk.current)
    return (
      <p className="whitespace-nowrap text-muted-foreground">
        No contract open
      </p>
    )
  const { current } = desk
  const call = callNow(current)
  const buy = ruleNow(signal?.rule ?? defaultPlan().rule, desk, current)
  const direction = call?.side === "yes" ? "up" : "down"
  return (
    <>
      {call === null ? (
        <p className="whitespace-nowrap text-muted-foreground">No odds yet</p>
      ) : (
        <p
          className={cn(
            "flex items-baseline gap-1.5 font-semibold whitespace-nowrap tabular-nums",
            DIRECTION_TEXT[direction]
          )}
        >
          <DirectionMark direction={direction} className="size-2.5" />
          <span className="text-sm">
            {sideWord(call.side)} {odds(call.odds)}
          </span>
          <span className="sr-only">
            chance that Bitcoin ends this window {direction}
          </span>
          {call.by === "kalshi" && (
            <span className="font-normal text-muted-foreground max-sm:sr-only">
              by Kalshi’s price
            </span>
          )}
        </p>
      )}
      {buy?.kind === "buy" && (
        <a
          href={contractUrl(current.spec)}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center touch-target"
        >
          <span className="flex h-6 items-center gap-1.5 rounded-md bg-primary px-2 font-semibold text-primary-foreground tabular-nums">
            Buy {sideWord(buy.side)} {cents(buy.price)}
            {buy.edge !== null && (
              <span className="font-normal max-lg:sr-only">
                {signedCents(buy.edge)}
                <span className="sr-only"> a contract after the fee</span>
              </span>
            )}
          </span>
          <span className="sr-only">
            on Kalshi. The rule of the bot would buy this now
            {signal && `: ${signal.name}`}
          </span>
        </a>
      )}
      {buy?.kind === "wait" && (
        <p className="whitespace-nowrap text-muted-foreground">
          No buy
          <span className="max-sm:sr-only">: {WAIT_WORDS[buy.why]}</span>
        </p>
      )}
    </>
  )
}
