"use client"

import { type BotSide, defaultPlan, DOLLAR, type Micros } from "@ktrader/core"
import { ruleNow, type WaitNow } from "@ktrader/core/call-now"
import { contractUrl } from "@ktrader/kalshi/links"
import { Explain } from "@ktrader/ui/kit/explain"
import { cents, dollars, signedCents, timeOfDay } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { sideWord } from "@ktrader/ui/lib/words"
import Link from "next/link"
import * as React from "react"

import type { Accounts, AccountTotal } from "@/app/bot/api"
import { readAccounts } from "@/app/bot/client"
import { ASK_EVERY_MS } from "@/app/bot/store"
import { botPath } from "@/app/bot/side"
import { CALL_EVERY_MS, MarketChip } from "@/components/shell/market-chip"
import { useHeldDesk, useIsPractice } from "@/lib/live"
import { ownerFetch } from "@/lib/owner/leave"
import { createPoll, pageSeen } from "@/lib/poll"

/**
 * Bitcoin's open 15-minute contract with the way to all open markets, and what both accounts
 * are worth. Where the page is about that contract, also whether the bot's rule would buy now.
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
    <Row className={className}>
      <MarketChip />
      {hasCall && <RuleInBar signal={null} />}
    </Row>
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
      <MarketChip />
      {hasCall && <RuleInBar signal={accounts?.signal ?? null} />}
      <ul
        aria-label="Accounts"
        className="ml-auto flex items-center gap-2.5 sm:gap-4"
      >
        {TOTALS.map(({ side, label, name }) => (
          <li key={side} className="relative flex items-center gap-0.5">
            <Total
              side={side}
              label={label}
              name={name}
              account={accounts?.[side] ?? null}
              isOld={isOld}
            />
            <Elsewhere name={name} account={accounts?.[side] ?? null} />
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
      "flex items-center gap-x-2.5 whitespace-nowrap max-sm:flex-wrap sm:gap-x-4 xl:gap-x-5",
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

/** As wide as "$1,234.56", so that nothing moves when a total arrives. The narrowest phones leave out the cents. */
const AMOUNT = "min-w-12 min-[25rem]:min-w-16"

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
      href={botPath(side)}
      className="flex items-center gap-1 touch-target hover:underline max-sm:flex-col max-sm:items-start max-sm:justify-center max-sm:gap-0"
    >
      <span aria-hidden="true" className="text-muted-foreground">
        {label}
      </span>
      <span className="sr-only">{name}</span>
      {total === null ? (
        <span className={cn(AMOUNT, "text-muted-foreground")}>
          <span aria-hidden="true">–</span>
          <span className="sr-only">not known yet</span>
        </span>
      ) : (
        <span
          className={cn(
            AMOUNT,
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

/** Which part of the total the bot cannot use yet. Nothing while that is less than a cent. */
export function Elsewhere({
  name,
  account,
}: {
  name: string
  account: AccountTotal | null
}) {
  // A server from before this change does not say it.
  const part = account?.elsewhere ?? 0
  if (!account || account.total === null || part < DOLLAR / 100) return null
  return (
    // On a phone the amount stands below its name, and the icon right behind the name.
    <Explain
      about={name}
      className="max-sm:absolute max-sm:top-1 max-sm:left-6 max-sm:my-0 max-sm:pointer-coarse:after:-inset-1"
    >
      {`${dollars(account.total)} in all. ${dollars(part)} of it is on another of Kalshi’s exchanges, where the bot can’t use it yet.`}
    </Explain>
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

/** On a phone it has a line of its own, below the chip and the accounts. */
const RULE_LINE =
  "flex items-center max-sm:order-last max-sm:min-h-8 max-sm:basis-full"

/** Nothing while no contract is open. The chip says that already. */
function RuleInBar({ signal }: { signal: Accounts["signal"] | null }) {
  const desk = useHeldDesk(CALL_EVERY_MS)
  // The line is there from the start, so that the page below does not move.
  if (desk === null) return <div className={RULE_LINE} />
  const { current } = desk
  if (!current) return null
  const buy = ruleNow(signal?.rule ?? defaultPlan().rule, desk, current)
  if (buy === null) return null
  return (
    <div className={RULE_LINE}>
      {buy.kind === "buy" && (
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
      {buy.kind === "wait" && (
        <p className="whitespace-nowrap text-muted-foreground">
          No buy: {WAIT_WORDS[buy.why]}
        </p>
      )}
    </div>
  )
}
