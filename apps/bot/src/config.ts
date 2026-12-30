/**
 * The settings of the bot's process, from its environment. What it trades, how
 * much and within which limits is not here: the owner sets that on the Bot page.
 */
import type { BotSwitches, Micros } from "@ktrader/core"
import { DEFAULT_MONEY, DOLLAR } from "@ktrader/core"

export type Env = Readonly<Record<string, string | undefined>>

/** What decides where an order goes. */
export interface VenueSwitches extends BotSwitches {
  /** The Kalshi subaccount that real money trades in until one is picked on the Bot page. Left out, it is the main account. */
  tradeSubaccount?: number
}

export interface Config {
  /** Whether this process is connected to the demo exchange in place of the real one, and in which subaccount real money trades until one is picked. */
  switches: VenueSwitches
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

  const switches: VenueSwitches = {
    allowDemo: isOn("BOT_ALLOW_DEMO"),
    ...(text("KALSHI_TRADE_SUBACCOUNT") !== "" && {
      tradeSubaccount: whole("KALSHI_TRADE_SUBACCOUNT", 0, 0, 63),
    }),
  }
  // The same sum that a new paper account gets with its first money settings.
  const paperCash =
    whole("BOT_PAPER_CASH", DEFAULT_MONEY.bankroll / DOLLAR, 1, 1_000_000) *
    DOLLAR
  const shiftMinutes = whole("BOT_SHIFT_MINUTES", 0, 1, 24 * 60)

  if (problems.length > 0) throw new ConfigError(problems.join("\n"))
  return {
    switches,
    paperCash,
    shiftMs: shiftMinutes === 0 ? null : shiftMinutes * MINUTE,
  }
}
