import type { TradedPart } from "@ktrader/core/strategy/traded-parts"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { Explain } from "@ktrader/ui/kit/explain"
import { percent } from "@ktrader/ui/lib/format"

import { legName, shareWords } from "@/app/bot/plan-words"
import { paidDollars } from "@/app/bot/small-money"
import { DataTable } from "@/components/data-table"
import { Money } from "@/components/money"

const shareOf = ({ market }: TradedPart): string =>
  market === null ? "Not in the plan" : shareWords(market.share)

/** What the bot trades, and what each strategy made on each asset and kind of contract. */
export function StrategyContracts({ parts }: { parts: readonly TradedPart[] }) {
  if (parts.length === 0) return null
  return (
    <section className="grid min-w-0 gap-3">
      <div className="flex items-center gap-1">
        <h3 className="font-medium">Strategies and contracts</h3>
        <Explain about="the share of the stake">
          The share is what the money settings give one trade. For a strategy
          whose stake grows, it is where the stake starts.
        </Explain>
      </div>
      <DataTable
        caption="Results by strategy, asset and contract type"
        rows={parts}
        keyOf={({ strategy, series }) => `${strategy ?? ""} ${series}`}
        columns={[
          {
            head: "Strategy",
            cell: (part) => {
              const { asset, kind } = factsOf(part.series)
              return (
                <>
                  <span className="block font-medium">
                    {part.rule ? legName(part.rule) : "Not known"}
                  </span>
                  {/* A narrow table has no room for the columns that say this. */}
                  <span className="block text-xs font-normal text-muted-foreground @min-[34rem]/table:hidden">
                    {asset.name}, {kind.name}, share {shareOf(part)}, fees{" "}
                    {paidDollars(part.fees)}
                  </span>
                </>
              )
            },
          },
          {
            head: "Asset",
            wideOnly: true,
            cell: ({ series }) => factsOf(series).asset.name,
          },
          {
            head: "Contract type",
            wideOnly: true,
            cell: ({ series }) => factsOf(series).kind.name,
          },
          {
            head: "Share of stake",
            numeric: true,
            wideOnly: true,
            cell: shareOf,
          },
          {
            head: "Trades",
            numeric: true,
            cell: ({ trades }) => trades.toLocaleString("en-US"),
          },
          {
            head: "Win rate",
            numeric: true,
            cell: ({ winRate }) =>
              winRate === null ? "–" : percent(winRate, 1),
          },
          {
            head: "Profit",
            numeric: true,
            cell: ({ net }) => <Money amount={net} />,
          },
          {
            head: "Fees",
            numeric: true,
            wideOnly: true,
            cell: ({ fees }) => paidDollars(fees),
          },
        ]}
      />
    </section>
  )
}
