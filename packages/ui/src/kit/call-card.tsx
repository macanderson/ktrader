"use client"

import { cost, qtyFromContracts } from "@ktrader/core/units"

import { useSteady } from "@ktrader/ui/hooks/use-steady"
import { FINAL_MINUTE } from "@ktrader/ui/kit/countdown"
import { Explain } from "@ktrader/ui/kit/explain"
import { LampCard, type Tone } from "@ktrader/ui/kit/lamp-card"
import { PlanStrip } from "@ktrader/ui/kit/plan-strip"
import { reasonWords } from "@ktrader/ui/kit/reason-text"
import { ContractButton, TradeButton } from "@ktrader/ui/kit/trade-button"
import type {
  MarketName,
  NoTradeReason,
  Plan,
  Quote,
  Score,
  Side,
} from "@ktrader/ui/lib/contract"
import {
  centsValue,
  contracts,
  dollars,
  hourOfDay,
  oddsValue,
  signedCentsValue,
  signedDollars,
  timeRange,
} from "@ktrader/ui/lib/format"
import { betterSide, oddsOf, priceOf } from "@ktrader/ui/lib/score"
import { cn } from "@ktrader/ui/lib/utils"
import {
  blockOf,
  callWord,
  KIND_WORDS,
  type Words,
} from "@ktrader/ui/lib/words"

const SIDES: Side[] = ["yes", "no"]
const ENDED: Words = {
  title: "The contract has ended",
  detail: "The average of the last 60 seconds decides the result.",
}
/** These can swap places with every tick, so the text follows only once one of them has lasted. */
const CLOSE_CALLS: NoTradeReason[] = ["fair_price", "unproven", "wide_spread"]
const LASTS = 2_000

const isCloseCall = (reason: NoTradeReason | null): boolean =>
  reason !== null && CLOSE_CALLS.includes(reason)

/**
 * How long the desk stands behind a price after Kalshi last confirmed it. The
 * engine makes no call on an older one: this is `THRESHOLDS.maxQuoteAgeMs` in
 * core's `decide.ts`, and a test in the web app keeps the two the same.
 */
export const PRICE_STANDS_MS = 2_000

/**
 * Whether the desk still stands behind this price. The reason for waiting
 * cannot tell: "too close to the end" or "just opened" comes before the engine
 * even looks at the age, so it says nothing about how old the price is.
 */
export function standsBehind(
  quote: Pick<Quote, "ts"> | null,
  score: Pick<Score, "ts" | "verdict">
): boolean {
  const { verdict } = score
  if (!quote) return false
  if (verdict.kind === "wait" && verdict.reason === "stale_data") return false
  // Written so that a broken time counts as old.
  return Math.abs(score.ts - quote.ts) <= PRICE_STANDS_MS
}

function windowName(market: MarketName): string {
  return market.kind === "updown"
    ? `${timeRange(market.openTs, market.closeTs)} ET`
    : `${market.label} at ${hourOfDay(market.closeTs)} ET`
}

function Figure({
  label,
  value,
  unit,
  className,
}: {
  label: React.ReactNode
  value: string | null
  unit: string
  className?: string
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="eyebrow whitespace-nowrap">{label}</dt>
      <dd className="mt-2 text-[clamp(1.625rem,8.6cqi,3.125rem)] leading-none display whitespace-nowrap">
        {value === null ? (
          <span className="opacity-50">
            <span aria-hidden="true">–</span>
            <span className="sr-only">not available</span>
          </span>
        ) : (
          <>
            {value}
            <span className="ml-[0.04em] text-[0.62em]">{unit}</span>
          </>
        )}
      </dd>
    </div>
  )
}

/** What the big word stands for while the card waits. */
function leadOf(plan: Plan | null): string {
  const confidence = plan?.basis.confidence
  const isUnproven = confidence === "unproven" || confidence === "against"
  // Near 50% the pick holds on for a moment after the other side has become the likelier one.
  if (plan && plan.side !== plan.finish && !((plan.edge ?? 0) > 0))
    return "Wait, close to even. Leaning"
  if (plan && plan.side !== plan.finish)
    return isUnproven
      ? "Wait, not proven. The cheap side is"
      : "Wait, but the cheap side is"
  return isUnproven ? "Wait, not proven. Leaning" : "Wait, but leaning"
}

export interface CallCardProps {
  market: MarketName
  /** Kalshi's prices and when they were last known to be right. Null while the desk has none. */
  quote: Pick<Quote, "bid" | "ask" | "ts"> | null
  /** Made from that quote, at the moment the desk was put together. */
  score: Score
  /** What ktrader would do with it, call or no call. Null while it has no odds. */
  plan: Plan | null
  /** The current time. Null while it is still unknown. */
  now: number | null
  /** This exact contract on Kalshi. The side is picked there. */
  href: string
  className?: string
}

/**
 * The answer to "should I buy, and which side?".
 *
 * It lights up only for a trade. Waiting is the normal answer, so the card stays
 * dark and says why. It still names the side ktrader leans to, with the prices to
 * get in and out at.
 */
export function CallCard({
  market,
  quote,
  score,
  plan,
  now,
  href,
  className,
}: CallCardProps) {
  const { verdict } = score
  const closed = now !== null && now >= market.closeTs
  const notOpen = now !== null && now < market.openTs
  // A call for a contract that has ended is no call at all.
  const trade = verdict.kind === "trade" && !closed ? verdict : null
  const reason = verdict.kind === "wait" ? verdict.reason : null
  const lasting = useSteady(reason, LASTS)
  const shownReason =
    isCloseCall(reason) && isCloseCall(lasting) ? lasting : reason
  const text = closed
    ? ENDED
    : shownReason &&
      reasonWords({ about: "wait", reason: shownReason, coin: market.coin })
  // A button never shows a price the desk has stopped standing behind.
  const stale = quote !== null && !standsBehind(quote, score)
  const quantity = qtyFromContracts(trade?.contracts ?? 0)
  const lean = trade || closed ? null : (plan?.side ?? null)
  const side = trade?.side ?? plan?.side ?? betterSide(score) ?? "yes"
  const tone: Tone = trade ? (trade.side === "yes" ? "up" : "down") : "wait"
  const word = trade
    ? callWord(market.kind, trade.side)
    : closed
      ? "CLOSED"
      : lean
        ? callWord(market.kind, lean)
        : "WAIT"

  const odds = plan ? plan.odds : oddsOf(side, score)
  const price = trade ? trade.price : priceOf(side, quote)
  const edge = trade
    ? trade.edge
    : closed
      ? null
      : plan
        ? plan.edge
        : side === "yes"
          ? score.edgeYes
          : score.edgeNo
  const until = notOpen ? market.openTs : market.closeTs
  const finalMinute = now !== null && !closed && until - now <= FINAL_MINUTE

  return (
    <article
      data-tone={tone}
      aria-label={`${KIND_WORDS[market.kind]}, ${windowName(market)}`}
      className={cn("@container/call grid gap-4", className)}
    >
      <LampCard
        tone={tone}
        kind={KIND_WORDS[market.kind]}
        name={windowName(market)}
        from={market.openTs}
        until={market.closeTs}
        countTo={until}
        countLabel={
          closed
            ? "closed"
            : notOpen
              ? "to open"
              : finalMinute
                ? "final minute"
                : "to close"
        }
        now={now}
        lead={
          trade
            ? plan && plan.side !== plan.finish
              ? "Buy now, the less likely side"
              : "Buy now"
            : closed
              ? "Time is up"
              : lean
                ? leadOf(plan)
                : "No pick yet"
        }
        answer={word}
        lean={lean && (lean === "yes" ? "up" : "down")}
        proven={plan?.proven}
        reason={
          text && (
            <div className="flex items-center gap-1">
              <p className="text-lg font-semibold tracking-tight">
                {text.title}
              </p>
              <Explain about={`"${text.title}"`} className="text-(--lamp-soft)">
                {text.detail}
              </Explain>
            </div>
          )
        }
      >
        <dl
          className={cn(
            "-mt-1 -mr-2 -mb-2 grid grid-cols-[auto_auto_auto] items-end justify-between gap-x-3 @min-[18.5rem]/lamp:grid-cols-[1fr_1fr_auto] @md/call:-mr-3 @md/call:-mb-3",
            stale && "[&_dd]:text-(--lamp-soft)"
          )}
        >
          <Figure
            className="pb-3 [&>dt]:text-(--lamp-soft)"
            label={
              market.kind === "updown"
                ? `Odds ${callWord("updown", side).toLowerCase()}`
                : `Odds ${callWord(market.kind, side)}`
            }
            value={odds === null ? null : oddsValue(odds)}
            unit="%"
          />
          <Figure
            className="pb-3 [&>dt]:text-(--lamp-soft)"
            label={
              <>
                Kalshi
                <span className="@max-[18.5rem]/lamp:sr-only"> price</span>
              </>
            }
            value={price === null ? null : centsValue(price)}
            unit="¢"
          />
          <Figure
            className={cn(
              "rounded-lg px-4 pt-3 pb-3",
              tone === "wait"
                ? "bg-raised [&>dt]:text-muted-foreground"
                : "bg-(--lamp-ink) text-(--lamp-fill)"
            )}
            label={
              <>
                Edge
                <span className="@max-[21rem]/lamp:sr-only"> after fees</span>
              </>
            }
            value={edge === null ? null : signedCentsValue(edge)}
            unit="¢"
          />
        </dl>
      </LampCard>

      {!closed && (
        <PlanStrip
          kind={market.kind}
          plan={plan}
          block={blockOf(score, plan)}
        />
      )}

      {trade && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 px-1 py-1 @min-[21rem]/call:flex @min-[21rem]/call:flex-wrap @min-[21rem]/call:justify-between @md/call:px-2">
          <Fact
            label={
              <span className="flex items-center gap-1">
                Contracts
                <Explain about="Contracts">
                  For $100, at half the Kelly stake. What a bot buys is set on
                  the Bot page.
                </Explain>
              </span>
            }
          >
            {contracts(quantity)}
          </Fact>
          <Fact label="Costs">
            {dollars(cost(trade.price, quantity))}
            <span className="ml-1 text-xs font-normal text-muted-foreground">
              + fee
            </span>
          </Fact>
          <Fact label="Expected">
            {signedDollars(cost(trade.edge, quantity))}
          </Fact>
        </dl>
      )}

      {closed ? (
        <ContractButton href={href} className="h-14 rounded-lg text-base">
          See the result on Kalshi
        </ContractButton>
      ) : (
        <div className="grid grid-cols-2 gap-2.5">
          {SIDES.map((option) => (
            <TradeButton
              key={option}
              side={option}
              price={stale ? null : priceOf(option, quote)}
              note={
                stale
                  ? "Price out of date"
                  : quote === null
                    ? "No price right now"
                    : undefined
              }
              href={href}
              emphasis={trade?.side === option ? "solid" : "quiet"}
            />
          ))}
        </div>
      )}

      <p aria-live="polite" className="sr-only">
        {trade
          ? `The call is ${word}.`
          : closed
            ? "This contract has closed."
            : "The call is wait."}
      </p>
    </article>
  )
}

function Fact({
  label,
  children,
}: {
  label: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div>
      <dt className="eyebrow text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg leading-tight display @md/call:text-xl">
        {children}
      </dd>
    </div>
  )
}
