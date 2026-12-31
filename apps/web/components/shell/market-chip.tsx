"use client"

import { BITCOIN_15M } from "@ktrader/kalshi/coins"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { nextWindow } from "@ktrader/kalshi/tickers"
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@ktrader/ui/components/popover"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { Countdown } from "@ktrader/ui/kit/countdown"
import { DIRECTION_TEXT, DirectionMark } from "@ktrader/ui/kit/direction"
import { bitcoin, cents, odds } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { callWord, levelName } from "@ktrader/ui/lib/words"
import { ChevronDownIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { askServer } from "@/app/bot/client"
import { type CoinNow, costsOf, predictionOf } from "@/app/coins/model"
import {
  bitcoinOf,
  type OpenGroup,
  type OpenMarket,
  openMarkets,
} from "@/app/coins/open-markets"
import { contractPath } from "@/app/trading/contracts"
import { useClock } from "@/components/live-provider"
import { MoreLink } from "@/components/more-link"
import { useHeldDesk, useIsPractice } from "@/lib/live"
import { ownerFetch } from "@/lib/owner/leave"
import { createPoll, pageSeen, type PollState } from "@/lib/poll"

/** How long a number stays before the next one replaces it, so that it can be read. */
export const CALL_EVERY_MS = 3_000
const ASK_EVERY_MS = 2_000

const UNASKED: PollState<CoinNow[]> = { value: null, problem: null }
const never = () => () => undefined

/** What the server knows about the 15-minute contracts, asked for only while it is wanted. */
function useCoins(isWanted: boolean): PollState<CoinNow[]> {
  // A new one each time: the answers of the last time are old by now.
  const poll = React.useMemo(
    () =>
      isWanted
        ? createPoll<CoinNow[]>({
            ask: () => askServer(ownerFetch, "/api/coins", {}),
            everyMs: ASK_EVERY_MS,
            ...pageSeen,
          })
        : null,
    [isWanted]
  )
  React.useEffect(() => poll?.start(), [poll])
  return React.useSyncExternalStore(
    poll?.subscribe ?? never,
    poll?.get ?? (() => UNASKED),
    () => UNASKED
  )
}

/**
 * Bitcoin's open 15-minute contract on every page: the side that is more likely, its chance
 * and what that side costs. A press shows every market that is open (`openMarkets`). The chip
 * is Bitcoin's row of that list, so the two never differ.
 */
export function MarketChip() {
  const [isOpen, setOpen] = React.useState(false)
  // A page that was left stays in the document, hidden. The list must not be open when it comes back.
  React.useLayoutEffect(() => () => setOpen(false), [])
  const isPractice = useIsPractice()
  const now = useClock()
  const desk = useHeldDesk(CALL_EVERY_MS)
  const own = bitcoinOf(desk)
  // Practice runs without a server, and its prices have nothing to do with the real ones.
  const { value, problem } = useCoins(
    isPractice === false && (isOpen || own === null || own.isUnread)
  )
  const groups =
    now === null
      ? null
      : openMarkets({
          ...{ now, desk, coins: value },
          isOld: problem !== null,
          isPractice: isPractice === true,
        })
  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border bg-card px-2 whitespace-nowrap tabular-nums transition-colors duration-150 hover:bg-muted aria-expanded:bg-muted sm:min-w-56 sm:px-2.5 pointer-coarse:h-9">
        <span className="font-semibold">
          BTC<span className="max-sm:sr-only"> 15 min</span>
        </span>
        <ChipCall groups={groups} />
        <span className="sr-only">. Show the open markets</span>
        <ChevronDownIcon
          aria-hidden="true"
          className={cn(
            "ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
            isOpen && "rotate-180"
          )}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-(--available-height) w-96 max-w-[calc(100vw-1rem)] gap-0 overflow-y-auto overscroll-contain p-0"
      >
        <OpenMarkets
          groups={groups ?? []}
          now={now}
          onLeave={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  )
}

const directionOfSide = (side: "yes" | "no") => (side === "yes" ? "up" : "down")

/** "▲ UP 64%". Grey when it is Kalshi's price and not ktrader's odds. */
function Predicted({
  kind,
  side,
  chance,
  by,
}: {
  kind: OpenMarket["kind"]
  side: "yes" | "no"
  chance: number
  by: CoinNow["by"]
}) {
  const direction = directionOfSide(side)
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1 font-semibold",
        by === "ktrader" ? DIRECTION_TEXT[direction] : "text-muted-foreground"
      )}
    >
      <DirectionMark direction={direction} className="size-2" />
      <span className="sr-only">
        {by === "ktrader" ? "ktrader predicts " : "By Kalshi’s price "}
      </span>
      {callWord(kind, side)} {odds(chance)}
    </span>
  )
}

/** What the chip says after the name. */
export function ChipCall({ groups }: { groups: readonly OpenGroup[] | null }) {
  const market = groups
    ?.flatMap(({ markets }) => markets)
    .find(({ series }) => series === BITCOIN_15M.series)
  if (groups !== null && market === undefined)
    return <span className="text-muted-foreground">Closed now</span>
  if (market === undefined || market.state === "asking")
    return (
      <>
        <Skeleton className="h-3 w-22 sm:w-28" />
        <span className="sr-only">Loading</span>
      </>
    )
  const { side, odds: chance, price } = predictionOf(market)
  return (
    <>
      {chance !== null && (
        <Predicted {...{ kind: market.kind, side, chance }} by={market.by} />
      )}
      <span className="text-muted-foreground">
        {price !== null ? (
          <>
            {chance === null && `${callWord(market.kind, side)} `}
            <span className="max-sm:sr-only">at </span>
            {cents(price)}
          </>
        ) : market.state === "unread" ? (
          "no price"
        ) : (
          "no offer"
        )}
      </span>
    </>
  )
}

/** Every open market, by kind, with the time that is left and the way to its page. */
export function OpenMarkets({
  groups,
  now,
  onLeave,
}: {
  groups: readonly OpenGroup[]
  now: number | null
  /** A link was followed. */
  onLeave: () => void
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-4 border-b px-3 py-2">
        <PopoverTitle className="text-sm font-semibold">
          Open markets
        </PopoverTitle>
        <MoreLink href="/markets" onClick={onLeave}>
          All markets
        </MoreLink>
      </div>
      {groups.length === 0 && now !== null && (
        <p className="flex items-baseline gap-1.5 px-3 py-4 text-muted-foreground">
          No market is open. The next one opens in
          <Countdown until={nextWindow(now).openTs} now={now} />
        </p>
      )}
      {groups.map(({ name, closeTs, markets }) => (
        <section key={`${name} ${closeTs}`} aria-label={name}>
          <h3 className="flex items-baseline justify-between gap-4 px-3 pt-3 pb-1 eyebrow text-muted-foreground">
            {name}
            <span>
              <Countdown
                until={closeTs}
                now={now}
                className="font-semibold text-foreground"
              />{" "}
              left
            </span>
          </h3>
          <ul>
            {markets.map((market) => (
              <Row key={market.series} market={market} onLeave={onLeave} />
            ))}
          </ul>
        </section>
      ))}
      <div className="h-1.5 shrink-0" />
    </>
  )
}

const detailOf = ({ spec, kind, price, state }: OpenMarket): string => {
  if (spec !== null)
    return kind === "range"
      ? `Nearest range: ${levelName(spec)}`
      : `Nearest level: above ${levelName(spec)}`
  if (price !== null) return bitcoin(price, price < 10 ? 4 : 2)
  return state === "asking" ? "" : "No price"
}

function Row({ market, onLeave }: { market: OpenMarket; onLeave: () => void }) {
  const { series, name, kind, state, up, by } = market
  const { side, odds: chance } = predictionOf(market)
  return (
    <li className="relative flex min-h-12 items-center gap-3 px-3 py-1 hover:bg-muted/60">
      <div className="min-w-0 flex-1">
        {/* The whole row leads there. */}
        <Link
          href={contractPath(factsOf(series))}
          onClick={onLeave}
          className="block truncate text-ui font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
        >
          {name}
        </Link>
        <p className="h-4 truncate text-xs text-muted-foreground tabular-nums">
          {detailOf(market)}
        </p>
      </div>
      {state === "asking" ? (
        <div className="grid justify-items-end gap-1.5">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-2.5 w-28" />
          <span className="sr-only">Loading</span>
        </div>
      ) : (
        <div className="shrink-0 text-right tabular-nums">
          <p className="text-ui">
            {up === null || chance === null ? (
              <span className="text-muted-foreground">No prediction</span>
            ) : (
              <Predicted {...{ kind, side, chance, by }} />
            )}
          </p>
          <p className="text-xs text-muted-foreground">{quoteWords(market)}</p>
        </div>
      )}
    </li>
  )
}

/** What each side costs now. */
function quoteWords(market: OpenMarket): string {
  if (market.state === "unread") return "No price now"
  const costs = costsOf(market)
  if (costs.yes === null && costs.no === null) return "No offer"
  return (["yes", "no"] as const)
    .map((side) => {
      const price = costs[side]
      return `${callWord(market.kind, side)} ${price === null ? "no offer" : cents(price)}`
    })
    .join(" · ")
}
