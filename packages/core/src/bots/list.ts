/**
 * The list of the owner's bots, and how those with real money share the account.
 *
 * WHO IS IN IT. The two bots from before there was a list, `paper` and `real`, and any
 * number of others. A paper bot has a paper account of its own. All bots with real
 * money trade the one account at Kalshi.
 *
 * ONE SERIES, ONE BOT WITH REAL MONEY. Kalshi keeps one position for each market of an
 * account, and a YES of one bot and a NO of another would cancel each other. So no two
 * bots with real money trade the same series (`seriesProblem`). A bot that was made for
 * the list trades the one series that it names. The old one trades what no other has.
 *
 * SHARES. The bots with real money share all of the capital: their shares always add up
 * to `WHOLE_SHARE`. Whoever changes one goes through `withShares`, `addBot` or `putAway`,
 * which keep the sum. What a bot may use right now is `partInForce` of the
 * capital, in `capital.ts`.
 */
import type { BotSide } from "../bot"

/** All of the capital. Shares are whole numbers of hundredths of a percent, so that they add up exactly. */
export const WHOLE_SHARE = 10_000

export interface ListedBot {
  /** `paper`, `real`, or a name of `isBotId`. It never changes: folders, runs and orders carry it. */
  readonly id: string
  /** What people call it. */
  readonly name: string
  readonly side: BotSide
  /** The one series that a bot with real money trades. Null on paper and for the old bot: those trade what their plan names. */
  readonly series: string | null
  /** The share of the capital of a bot with real money. Null on paper. */
  readonly share: number | null
  /** The strategy version of a paper bot, like `above-98@1`: the one that it was made for, and from when it is put away the one that it traded alone last. Null when there is none, and with real money. `versions.ts` goes by it. */
  readonly version: string | null
  readonly createdTs: number
  /** When it was put away. It trades no more, and its runs stay. Null while it is in use. */
  readonly archivedTs: number | null
}

export type BotList = readonly ListedBot[]

/** The id of a bot that was made for the list. It is part of run and order ids, so it has no dash and few characters. */
export const isBotId = (id: string): boolean => /^b[0-9a-z]{5}$/.test(id)
export const BOT_ID_LENGTH = 6

const old = (side: BotSide, name: string): ListedBot => ({
  id: side,
  name,
  side,
  series: null,
  share: side === "real" ? WHOLE_SHARE : null,
  version: null,
  createdTs: 0,
  archivedTs: null,
})

/** The id of the paper bot whose profit the app shows as that of paper. The others try out strategies. */
export const MAIN_PAPER_BOT = "paper"

/**
 * Whether the one number of its side counts this bot: every bot with real money, and of those on
 * paper the main one alone (the owner's decision of 1 January 2027). The others often make the same
 * trade, so each is shown by itself and never added to another.
 */
export const countsForSide = ({
  id,
  side,
}: Pick<ListedBot, "id" | "side">): boolean =>
  side === "real" || id === MAIN_PAPER_BOT

/** The list of somebody who has never made a bot. */
export const OLD_BOTS: BotList = [
  old("real", "Real money"),
  old(MAIN_PAPER_BOT, "Paper"),
]

export const inUse = (bots: BotList): ListedBot[] =>
  bots.filter(({ archivedTs }) => archivedTs === null)

/** The bots that share the account at Kalshi. */
export const withRealMoney = (bots: BotList): ListedBot[] =>
  inUse(bots).filter(({ side }) => side === "real")

/** Whole numbers in the proportions of `weights` that add up to `total`. What rounding leaves goes to the largest remainders, the first of equals first. With no weight at all, everyone gets the same. */
function proportional(weights: readonly number[], total: number): number[] {
  const sum = weights.reduce((all, one) => all + one, 0)
  const exact = weights.map((weight) =>
    sum === 0 ? total / weights.length : (weight * total) / sum
  )
  const whole = exact.map(Math.floor)
  const left = total - whole.reduce((all, one) => all + one, 0)
  const first = exact
    .map((value, at) => ({ at, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest || a.at - b.at)
    .slice(0, left)
  for (const { at } of first) whole[at] = (whole[at] ?? 0) + 1
  return whole
}

const setShares = (
  bots: BotList,
  shares: ReadonlyMap<string, number>
): BotList =>
  bots.map((bot) => {
    const share = shares.get(bot.id)
    return share === undefined ? bot : { ...bot, share }
  })

/** Gives the bots with real money, without `except`, `total` between them, in the proportions that they have. */
function rescaled(
  bots: BotList,
  total: number,
  except: readonly string[] = []
): BotList {
  const others = withRealMoney(bots).filter(({ id }) => !except.includes(id))
  if (others.length === 0) return bots
  const shares = proportional(
    others.map(({ share }) => share ?? 0),
    total
  )
  return setShares(
    bots,
    new Map(others.map(({ id }, at) => [id, shares[at] ?? 0]))
  )
}

const isShare = (share: number): boolean =>
  Number.isInteger(share) && share >= 0 && share <= WHOLE_SHARE

/**
 * Why these are no shares for the bots with real money, as one sentence for the owner. Null
 * when they are. A bot that `shares` leaves out gets a part of what is left.
 */
export function sharesProblem(
  bots: BotList,
  shares: Readonly<Record<string, number>>
): string | null {
  const sharing = withRealMoney(bots)
  if (Object.keys(shares).some((id) => !sharing.some((bot) => bot.id === id)))
    return "One of these bots is no longer there. Load the page again."
  const given = Object.values(shares)
  if (!given.every(isShare)) return "Each share is a number from 0 to 100."
  const sum = given.reduce((all, one) => all + one, 0)
  const isWhole = given.length === sharing.length
  if (isWhole ? sum === WHOLE_SHARE : sum <= WHOLE_SHARE) return null
  return `The shares add up to ${sum / 100}%. Together they have to be 100%.`
}

/**
 * Gives these bots their shares at once. The others keep their proportions in what is
 * left. Ask `sharesProblem` first.
 */
export function withShares(
  bots: BotList,
  shares: Readonly<Record<string, number>>
): BotList {
  const problem = sharesProblem(bots, shares)
  if (problem !== null) throw new Error(problem)
  const given = Object.entries(shares)
  const left = given.reduce((rest, [, share]) => rest - share, WHOLE_SHARE)
  return rescaled(setShares(bots, new Map(given)), left, Object.keys(shares))
}

/** Who has a series already, of the bots with real money. The old bot has what its plan trades and what it still holds: `traded` says that. */
const holderOf = (
  bots: BotList,
  series: string,
  traded: Readonly<Record<string, readonly string[]>>,
  except: string
): ListedBot | undefined =>
  withRealMoney(bots).find(
    (bot) =>
      bot.id !== except &&
      (bot.series === series || (traded[bot.id] ?? []).includes(series))
  )

/**
 * Why a bot may not trade these series, as one sentence for the owner. Null when it
 * may. Paper bots may trade everything, as each has an account of its own.
 *
 * @param traded By bot: the series that it trades and those that it still holds something on.
 * @param wordsFor What people call a series.
 */
export function seriesProblem(
  bots: BotList,
  bot: Pick<ListedBot, "id" | "side" | "series" | "name">,
  series: readonly string[],
  traded: Readonly<Record<string, readonly string[]>>,
  wordsFor: (series: string) => string = (one) => one
): string | null {
  if (bot.side === "paper") return null
  const other =
    bot.series === null ? undefined : series.find((one) => one !== bot.series)
  if (other !== undefined)
    return `${bot.name} trades ${wordsFor(bot.series ?? "")} only. Make another bot for ${wordsFor(other)}.`
  for (const one of series) {
    const holder = holderOf(bots, one, traded, bot.id)
    if (holder) {
      const free =
        holder.series === null
          ? `Stop ${holder.name} or take ${wordsFor(one)} off it`
          : `Put ${holder.name} away`
      return `${holder.name} already trades ${wordsFor(one)} with real money. Kalshi keeps one position for each market, so only one bot can. ${free} first, or choose another contract type.`
    }
  }
  return null
}

/** Puts a new bot on the list. With real money it gets `share`, or all when it is alone, and the others keep their proportions in what is left. */
export function addBot(
  bots: BotList,
  bot: Omit<ListedBot, "archivedTs">
): BotList {
  if (bots.some(({ id }) => id === bot.id))
    throw new Error(`There is a bot ${bot.id} already.`)
  const more = [...bots, { ...bot, archivedTs: null }]
  if (bot.side === "paper") return more
  const isAlone = withRealMoney(bots).length === 0
  return withShares(more, {
    [bot.id]: isAlone ? WHOLE_SHARE : (bot.share ?? 0),
  })
}

/** Whether a bot was there before the list. The server's scripts and older versions of the bot count on these two, so they stay on it. */
export const isOldBot = (id: string): boolean =>
  OLD_BOTS.some((old) => old.id === id)

/**
 * Takes a bot out of use. Its share goes to the other bots with real money, in their proportions.
 *
 * @param traded The strategy version that a paper bot traded alone until now (`onlyVersionOf`). Null
 * when it was none, or nobody knows: then the one that it was made for stays noted.
 */
export function putAway(
  bots: BotList,
  id: string,
  now: number,
  traded: string | null = null
): BotList {
  if (isOldBot(id)) throw new Error(`The bot ${id} stays on the list.`)
  const rest = bots.map((bot) =>
    bot.id === id && bot.archivedTs === null
      ? {
          ...bot,
          archivedTs: now,
          version: bot.side === "paper" ? (traded ?? bot.version) : null,
        }
      : bot
  )
  return rescaled(rest, WHOLE_SHARE)
}

/** The list with another name for one bot. Its id stays, and with it everything that it wrote. */
export const renameBot = (bots: BotList, id: string, name: string): BotList =>
  bots.map((bot) => (bot.id === id ? { ...bot, name } : bot))
