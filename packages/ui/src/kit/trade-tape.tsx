import { opposite } from "@ktrader/core/units"

import { DirectionMark } from "@ktrader/ui/kit/direction"
import { isBig, SizeTierLabel } from "@ktrader/ui/kit/size-tier"
import type { ParentOrder } from "@ktrader/ui/lib/contract"
import {
  cents,
  compactDollars,
  roughContracts,
  timeWithSeconds,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { sideWord } from "@ktrader/ui/lib/words"

/**
 * Incoming orders, newest first. Prints that came from one order are one row.
 * Whale and mega orders stand out; the name column says "size", because the tape
 * never says who.
 */
export function TradeTape({
  orders,
  className,
}: {
  /** Of one contract, newest first: a row does not say which contract it is about. */
  orders: readonly ParentOrder[]
  className?: string
}) {
  // Among small ones a big order stands out. A list of nothing but big ones needs no highlight.
  const mixed = orders.some(({ tier }) => !isBig(tier))
  return (
    <div
      role="group"
      aria-label="Recent orders"
      tabIndex={0}
      className={cn("@container/tape relative overflow-x-auto", className)}
    >
      <table className="w-full figure text-ui">
        <caption className="sr-only">
          Recent orders, newest first, with the side they bought and their size
        </caption>
        <thead className="font-sans text-muted-foreground">
          <tr className="[&>th]:border-b [&>th]:border-border-strong [&>th]:pr-3 [&>th]:pb-2 [&>th]:text-left [&>th]:eyebrow [&>th:first-child]:pl-2 [&>th:last-child]:pr-2">
            <th scope="col">Time</th>
            <th scope="col">Size</th>
            <th scope="col">Bought</th>
            <th scope="col" className="text-right!">
              <span className="@max-[26rem]/tape:sr-only">Contracts</span>
              <span
                aria-hidden="true"
                className="hidden @max-[26rem]/tape:inline"
              >
                Qty
              </span>
            </th>
            <th scope="col" className="text-right! @max-[26rem]/tape:hidden">
              Price
            </th>
            <th scope="col" className="text-right!">
              Paid
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {orders.map((order) => (
            <TapeRow
              key={order.id}
              order={order}
              highlight={mixed && isBig(order.tier)}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function TapeRow({
  order,
  highlight,
}: {
  order: ParentOrder
  highlight: boolean
}) {
  const big = isBig(order.tier)
  const paid = order.taker === "yes" ? order.avgPrice : opposite(order.avgPrice)
  return (
    <tr
      className={cn(
        "whitespace-nowrap [&>td]:py-2 [&>td]:pr-3 [&>td]:align-baseline [&>td:first-child]:pl-2 [&>td:last-child]:pr-2",
        big ? "text-foreground" : "text-soft",
        highlight && "bg-muted"
      )}
    >
      <td className="text-muted-foreground">
        {timeWithSeconds(order.ts).slice(0, -3)}
      </td>
      <td className="font-sans tracking-normal">
        <SizeTierLabel tier={order.tier} className={big ? "font-medium" : ""} />
      </td>
      <td>
        <span
          className={cn(
            "inline-flex items-baseline gap-1.5 font-medium",
            order.taker === "yes" ? "text-up" : "text-down"
          )}
        >
          <DirectionMark direction={order.taker === "yes" ? "up" : "down"} />
          {sideWord(order.taker)}
        </span>
        {order.sweep && (
          <span
            title={`Took out ${order.levels} price levels at once`}
            className="ml-2 rounded-sm bg-raised px-1 py-px font-sans text-2xs tracking-normal text-soft @max-[34rem]/tape:hidden"
          >
            swept {order.levels} levels
          </span>
        )}
      </td>
      <td className="text-right">{roughContracts(order.qty)}</td>
      <td className="text-right @max-[26rem]/tape:hidden">{cents(paid, 1)}</td>
      <td className={cn("text-right", big && "font-semibold")}>
        {compactDollars(order.cost)}
      </td>
    </tr>
  )
}
