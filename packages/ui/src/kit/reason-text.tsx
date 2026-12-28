import type {
  BacktestVerdict,
  NoTradeReason,
  StopReason,
} from "@ktrader/ui/lib/contract"
import { cn } from "@ktrader/ui/lib/utils"
import {
  BACKTEST_WORDS,
  NO_TRADE_WORDS,
  STOP_WORDS,
  type Words,
} from "@ktrader/ui/lib/words"

export type Reason =
  | { about: "wait"; reason: NoTradeReason }
  | { about: "stop"; reason: StopReason }
  | { about: "backtest"; reason: BacktestVerdict }

export function reasonWords(reason: Reason): Words {
  switch (reason.about) {
    case "wait":
      return NO_TRADE_WORDS[reason.reason]
    case "stop":
      return STOP_WORDS[reason.reason]
    case "backtest":
      return BACKTEST_WORDS[reason.reason]
  }
}

/** Why nothing is being traded, why the bot stopped, or what a backtest means, in plain words. */
export function ReasonText({
  className,
  ...reason
}: Reason & { className?: string }) {
  return <TitleAndDetail {...reasonWords(reason)} className={className} />
}

export function TitleAndDetail({
  title,
  detail,
  className,
}: Words & { className?: string }) {
  return (
    <div className={cn("space-y-1", className)}>
      <p className="font-semibold text-foreground">{title}</p>
      <p className="text-muted-foreground">{detail}</p>
    </div>
  )
}
