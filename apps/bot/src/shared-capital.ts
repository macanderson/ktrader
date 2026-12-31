/**
 * The place where one bot trades with real money, on an account that several bots share.
 *
 * The bot sees its own part: the positions on its own series, and in place of the cash of
 * the account the cash that its share gives it (`@ktrader/core/bots/capital`). So nothing
 * else in the bot knows of the others. A bot that shares with nobody sees the account as
 * it is.
 *
 * The cash follows from the positions, so both numbers come from one look at the account:
 * whoever asks for both at once gets one answer.
 */
import type { Micros, OrderGateway, Position } from "@ktrader/core"
import { allotted, seesSeries, sharersOf } from "@ktrader/core/bots/capital"
import type { Allotment, CapitalClaim } from "@ktrader/core/bots/capital"
import type { ListedBot } from "@ktrader/core/bots/list"
import { seriesOf } from "@ktrader/kalshi/coins"

interface Reading {
  positions: Promise<Position[]>
  cash: Promise<Micros>
}

/**
 * @param account The number of the account at Kalshi that the gateway trades in. It is not
 *   taken from the claims: they still name the one before while a bot moves.
 * @param tell Hears what the account came to, each time the bot reads its cash.
 */
export function shareCapital(
  gateway: OrderGateway,
  bot: Pick<ListedBot, "id" | "series">,
  account: number,
  claims: () => readonly CapitalClaim[],
  tell: (allotment: Allotment) => void
): void {
  const positions = gateway.positions.bind(gateway)
  const balance = gateway.balance.bind(gateway)
  let reading: Reading | null = null
  const look = (): Reading => {
    if (reading) return reading
    const now: Reading = { positions: positions(), cash: balance() }
    // Whoever asks for one of them alone does not wait for the other, and its failure is not theirs.
    now.positions.catch(() => undefined)
    now.cash.catch(() => undefined)
    reading = now
    queueMicrotask(() => {
      reading = null
    })
    return now
  }
  gateway.positions = async () => {
    const all = await look().positions
    const others = claims()
    return all.filter(({ ticker }) => seesSeries(others, bot, seriesOf(ticker)))
  }
  gateway.balance = async () => {
    const now = look()
    const [held, cash] = await Promise.all([now.positions, now.cash])
    const allotment = allotted(
      { cash, positions: held },
      sharersOf(claims(), bot.id, account),
      bot.id,
      seriesOf
    )
    tell(allotment)
    return allotment.cash
  }
}
