import type { BotStatusDetails } from "@ktrader/core"

import { elsewhereWords, MOVE_CASH_URL } from "./words"

/** The cash in other parts of the Kalshi account, why the bot does not use it, and where a person can move it. Nothing while there is none. */
export function CashElsewhere({
  status,
}: {
  status: Pick<BotStatusDetails, "cashElsewhere" | "movesCash" | "cashStuck">
}) {
  const words = elsewhereWords(status)
  if (words === null) return null
  const isComing = status.movesCash === true && status.cashStuck === undefined
  return (
    <p className="border-t pt-4 text-ui text-soft">
      {words}
      {/* While the bot is moving it, there is nothing for a person to do. */}
      {!isComing && (
        <>
          {" "}
          <a
            href={MOVE_CASH_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium underline underline-offset-4 hover:text-foreground"
          >
            Move it on Kalshi
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </>
      )}
    </p>
  )
}
