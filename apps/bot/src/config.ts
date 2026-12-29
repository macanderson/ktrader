/**
 * The bot's settings. All of them come from the environment of its own
 * process: nothing here can be changed from the browser.
 */
import type { BotSwitches, Micros, RiskLimits } from "@ktrader/core"
import { DEFAULT_LIMITS, DOLLAR } from "@ktrader/core"

export type Env = Readonly<Record<string, string | undefined>>

export interface Config {
  /** What this process may trade on besides paper. */
  switches: BotSwitches
  /** The ceilings of this process, for the demo exchange and for real money. On paper the owner's limits are the only ones. */
  ceilings: RiskLimits
  /** Paper money that new paper books start with. */
  paperCash: Micros
  /** How long this process trades before it hands over. Null: until it is told to stop. */
  shiftMs: number | null
}

/** The settings are wrong. The message lists every problem and what to set. */
export class ConfigError extends Error {
  override readonly name = "ConfigError"
}

const MINUTE = 60_000

/** The ceilings that can be set, with the unit the owner writes them in. */
const CEILINGS: Record<
  Exclude<keyof RiskLimits, "maxQuoteAgeMs" | "minSecondsToClose">,
  { name: string; unit: "dollars" | "count" }
> = {
  maxOrderContracts: { name: "BOT_MAX_ORDER_CONTRACTS", unit: "count" },
  maxMarketLoss: { name: "BOT_MAX_MARKET_LOSS", unit: "dollars" },
  maxOpenLoss: { name: "BOT_MAX_OPEN_LOSS", unit: "dollars" },
  maxDailyLoss: { name: "BOT_MAX_DAILY_LOSS", unit: "dollars" },
  maxTotalLoss: { name: "BOT_MAX_TOTAL_LOSS", unit: "dollars" },
  maxDrawdown: { name: "BOT_MAX_DRAWDOWN", unit: "dollars" },
  maxOrdersPerMinute: { name: "BOT_MAX_ORDERS_PER_MINUTE", unit: "count" },
  maxOpenOrders: { name: "BOT_MAX_OPEN_ORDERS", unit: "count" },
}

/** The most that a ceiling in dollars can be set to. Nobody means more by accident. */
const MOST_DOLLARS = 100_000
const MOST_COUNT = 1_000

export function readConfig(env: Env): Config {
  const problems: string[] = []
  const text = (name: string): string => env[name]?.trim() ?? ""

  /** A switch is on with exactly "true". Anything else that is not empty is a mistake, and a mistake never switches something on. */
  const isOn = (name: string): boolean => {
    const value = text(name)
    if (value === "true") return true
    if (value !== "" && value !== "false")
      problems.push(
        `${name} is ${JSON.stringify(value)}. Set it to true, or leave it out.`
      )
    return false
  }

  const whole = (
    name: string,
    fallback: number,
    least: number,
    most: number
  ): number => {
    const value = text(name)
    if (value === "") return fallback
    const number = Number(value)
    if (Number.isInteger(number) && number >= least && number <= most)
      return number
    problems.push(
      `${name} is ${JSON.stringify(value)}. Set it to a whole number from ${least} to ${most}, or leave it out for ${fallback}.`
    )
    return fallback
  }

  const switches = {
    allowLive: isOn("BOT_ALLOW_LIVE"),
    allowDemo: isOn("BOT_ALLOW_DEMO"),
  }
  if (switches.allowLive && switches.allowDemo)
    problems.push(
      "BOT_ALLOW_LIVE and BOT_ALLOW_DEMO are both set. One process trades on one exchange: leave one of them out."
    )

  const ceilings = { ...DEFAULT_LIMITS }
  for (const [key, { name, unit }] of Object.entries(CEILINGS) as [
    keyof typeof CEILINGS,
    (typeof CEILINGS)[keyof typeof CEILINGS],
  ][]) {
    const scale = unit === "dollars" ? DOLLAR : 1
    const most = unit === "dollars" ? MOST_DOLLARS : MOST_COUNT
    ceilings[key] = whole(name, DEFAULT_LIMITS[key] / scale, 1, most) * scale
  }

  const paperCash = whole("BOT_PAPER_CASH", 1_000, 1, 1_000_000) * DOLLAR
  const shiftMinutes = whole("BOT_SHIFT_MINUTES", 0, 1, 24 * 60)

  if (problems.length > 0) throw new ConfigError(problems.join("\n"))
  return {
    switches,
    ceilings,
    paperCash,
    shiftMs: shiftMinutes === 0 ? null : shiftMinutes * MINUTE,
  }
}
