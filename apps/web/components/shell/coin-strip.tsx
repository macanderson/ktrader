"use client"

import type { Desk } from "@ktrader/core"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { DIRECTION_TEXT, DirectionMark } from "@ktrader/ui/kit/direction"
import { bitcoin, cents, odds } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { callWord } from "@ktrader/ui/lib/words"
import Link from "next/link"
import * as React from "react"

import { askServer } from "@/app/bot/client"
import { BAR_SERIES, type CoinNow, predictionOf } from "@/app/coins/model"
import { contractPath } from "@/app/trading/contracts"
import { useHeldDesk, useIsPractice } from "@/lib/live"
import { ownerFetch } from "@/lib/owner/leave"
import { createPoll, pageSeen } from "@/lib/poll"

const EVERY_MS = 2_000
const [BITCOIN] = BAR_SERIES

/** Bitcoin as this browser reads it by itself, which is newer than what the server says. */
function bitcoinOf(desk: Desk | null): CoinNow | null {
  if (!BITCOIN || !desk?.index) return null
  const { plan = null, quote = null } = desk.current ?? {}
  return {
    ...{ series: BITCOIN.series, id: "BTC", name: BITCOIN.coin.name },
    price: desk.index.value,
    bid: quote?.bid ?? null,
    ask: quote?.ask ?? null,
    up: plan && (plan.finish === "yes" ? plan.finishOdds : 1 - plan.finishOdds),
  }
}

/**
 * One line under the bar, on every page: what each coin costs, which result of its open
 * 15-minute contract ktrader thinks is more likely, and what that side costs on Kalshi.
 */
export function CoinStrip({
  hasBitcoin,
}: {
  /** False where the bar above has Bitcoin's price already. */
  hasBitcoin: boolean
}) {
  const isPractice = useIsPractice()
  const own = bitcoinOf(useHeldDesk(1_000))
  // Practice runs without a server, and its prices have nothing to do with the real ones.
  if (isPractice === false) return <Asking own={own} hasBitcoin={hasBitcoin} />
  if (isPractice && !hasBitcoin) return null
  // Empty until the first prices, so that the page below does not move when they come.
  return <Coins coins={own && hasBitcoin ? [own] : []} />
}

function Asking({
  own,
  hasBitcoin,
}: {
  own: CoinNow | null
  hasBitcoin: boolean
}) {
  const [poll] = React.useState(() =>
    createPoll<CoinNow[]>({
      ask: () => askServer(ownerFetch, "/api/coins", {}),
      everyMs: EVERY_MS,
      ...pageSeen,
    })
  )
  const { value } = React.useSyncExternalStore(
    poll.subscribe,
    poll.get,
    poll.get
  )
  React.useEffect(() => poll.start(), [poll])
  const coins = (value ?? (own ? [own] : [])).map((coin) =>
    own && coin.series === own.series ? own : coin
  )
  return (
    <Coins
      coins={coins.filter(
        ({ series }) => hasBitcoin || series !== BITCOIN?.series
      )}
    />
  )
}

const Coins = ({ coins }: { coins: readonly CoinNow[] }) => (
  // It scrolls sideways on a phone. Without `relative`, the words for screen readers make the page wider.
  <div className="relative overflow-x-auto border-t border-border/60 [scrollbar-width:none]">
    <ul
      aria-label="Coins"
      className="flex h-9 w-max items-center gap-x-1 px-2 text-xs md:px-4"
    >
      {coins.map((coin) => (
        <Coin key={coin.series} coin={coin} />
      ))}
    </ul>
  </div>
)

function Coin({ coin }: { coin: CoinNow }) {
  const { series, id, name, price } = coin
  const { side, odds: chance, price: costs } = predictionOf(coin)
  const direction = side === "yes" ? "up" : "down"
  return (
    <li>
      <Link
        href={contractPath(factsOf(series))}
        className="flex h-8 items-baseline gap-1.5 rounded-md px-2 leading-8 whitespace-nowrap tabular-nums hover:bg-muted"
      >
        <abbr title={name} className="font-semibold no-underline">
          {id}
        </abbr>
        <span>
          {price === null ? "No price" : bitcoin(price, price < 10 ? 4 : 2)}
        </span>
        {chance !== null && (
          <span
            className={cn(
              "inline-flex items-baseline gap-1 font-medium",
              DIRECTION_TEXT[direction]
            )}
          >
            <DirectionMark direction={direction} className="size-2" />
            <span className="sr-only">ktrader predicts </span>
            {callWord("updown", side)} {odds(chance)}
          </span>
        )}
        <span className="text-muted-foreground">
          {costs === null
            ? "no offer"
            : `${chance === null ? `${callWord("updown", side)} ` : ""}at ${cents(costs)}`}
        </span>
      </Link>
    </li>
  )
}
