/** Whose bots trade a strategy right now, and what they still hold of it. */
import type { StrategyUse } from "@/lib/sharing/api"

const wordsFor = ({ isOn, holds }: StrategyUse): string =>
  [
    isOn ? "the bot is on" : "the bot is off",
    ...(holds > 0 ? [`${holds} open ${holds === 1 ? "trade" : "trades"}`] : []),
  ].join(", ")

export const Uses = ({ usedBy }: { usedBy: readonly StrategyUse[] }) => (
  <div>
    <h4 className="text-ui font-medium">Who trades it now</h4>
    <ul className="mt-1 grid gap-1 text-ui">
      {usedBy.map((one) => (
        <li key={one.userId}>
          <span className="font-medium">{one.name}</span>: {wordsFor(one)}
        </li>
      ))}
    </ul>
  </div>
)
