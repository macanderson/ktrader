import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { SizeTierLabel, TIERS_BY_SIZE } from "@ktrader/ui/kit/size-tier"
import type { FlowStats } from "@ktrader/ui/lib/contract"
import { compactDollars, signedCompactDollars } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

/**
 * Which way each order size leans: dollars spent on YES minus dollars spent on
 * NO. Right of the middle is YES, left is NO.
 */
export function SizeSplit({
  flow,
  className,
}: {
  flow: Pick<FlowStats, "tiers">
  className?: string
}) {
  const rows = TIERS_BY_SIZE.map((tier) => {
    const { yes, no, orders } = flow.tiers[tier]
    return { tier, yes, no, orders, net: yes - no }
  })
  const widest = Math.max(...rows.map((row) => Math.abs(row.net)), 1)
  return (
    <table className={cn("@container/split w-full text-ui", className)}>
      <caption className="sr-only">
        Dollars spent on YES and on NO by order size
      </caption>
      <thead className="text-muted-foreground">
        <tr>
          <th scope="col" className="w-px pb-1 text-left eyebrow">
            Size
          </th>
          <th
            scope="col"
            className="px-4 pb-1 text-left eyebrow"
            aria-label="Which side it leans to"
          >
            <span className="flex justify-between">
              <span>◀ No</span>
              <span>Yes ▶</span>
            </span>
          </th>
          <th scope="col" className="w-px pb-1 text-right eyebrow">
            Net
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ tier, yes, no, orders, net }) => (
          <tr
            key={tier}
            className={orders === 0 ? "text-muted-foreground" : undefined}
          >
            <th scope="row" className="py-1.5 text-left font-medium">
              <SizeTierLabel tier={tier} />
            </th>
            <td className="px-4 py-1.5">
              <span aria-hidden="true" className="relative block h-3.5">
                <span className="absolute inset-x-0 top-1/2 h-px bg-border-strong" />
                <span
                  className={cn(
                    "absolute inset-y-0.5 motion-safe:transition-[width] motion-safe:duration-300",
                    net >= 0
                      ? "left-1/2 rounded-r-sm bg-up-mark"
                      : "right-1/2 rounded-l-sm bg-down-mark"
                  )}
                  style={{ width: `${(Math.abs(net) / widest) * 50}%` }}
                />
                <span className="absolute inset-y-0 left-1/2 -ml-px w-0.5 bg-soft" />
              </span>
              <span className="sr-only">
                {compactDollars(yes)} on YES, {compactDollars(no)} on NO, from{" "}
                {orders} {orders === 1 ? "order" : "orders"}
              </span>
            </td>
            <td
              className={cn(
                "py-1.5 text-right figure font-medium whitespace-nowrap",
                DIRECTION_TEXT[directionOf(net)]
              )}
            >
              {signedCompactDollars(net)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
