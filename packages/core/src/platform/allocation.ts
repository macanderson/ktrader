/**
 * Splits what a thin market can take between the bots that want it.
 *
 * Every account is treated the same, the owner's too. How many bots an account runs
 * makes no difference to its part.
 */
import type { Qty } from "../units"

export interface Want {
  accountId: string
  /** One bot asks once for a signal, and no two accounts share a bot id. */
  botId: string
  qty: Qty
}

export interface AllocationRequest {
  signalId: string
  /** `capacity` of the signal. */
  capacity: Qty
  wants: readonly Want[]
}

/**
 * What each bot may buy, by bot id, to the hundredth of a contract. A bot that gets nothing is in it
 * with 0. The order of `wants` makes no difference. A size that makes no sense counts as
 * nothing, so that one broken bot does not stop the others.
 */
export function allocate({
  signalId,
  capacity,
  wants,
}: AllocationRequest): Map<string, Qty> {
  const room = countable(capacity)
  const accounts = new Map<string, Map<string, Qty>>()
  const seen = new Set<string>()
  for (const { accountId, botId, qty } of wants) {
    if (seen.has(botId))
      throw new Error(`The bot ${botId} asks twice for ${signalId}.`)
    seen.add(botId)
    const bots = accounts.get(accountId) ?? new Map<string, Qty>()
    // Nobody can get more than there is, and small numbers add up exactly.
    bots.set(botId, Math.min(countable(qty), room))
    accounts.set(accountId, bots)
  }

  const wanted = new Map(
    Array.from(accounts, ([accountId, bots]) => [
      accountId,
      Array.from(bots.values()).reduce((sum, qty) => sum + qty, 0),
    ])
  )
  const parts = split(room, wanted, placeOf(signalId))
  const result = new Map<string, Qty>()
  for (const [accountId, bots] of accounts)
    for (const [botId, qty] of split(
      parts.get(accountId) ?? 0,
      bots,
      // A place of its own: with the same one for both, the last hundredth could always go to the same bot.
      placeOf(`${signalId}:${accountId}`)
    ))
      result.set(botId, qty)
  return result
}

/**
 * Gives everybody an equal share up to what they want, and shares out what is left again.
 * When there is less than a hundredth of a contract for each, the last ones go around from `place`.
 */
function split(
  total: Qty,
  wants: ReadonlyMap<string, Qty>,
  place: number
): Map<string, Qty> {
  const given = new Map(Array.from(wants.keys(), (id) => [id, 0]))
  const give = (id: string, qty: Qty): void => {
    given.set(id, (given.get(id) ?? 0) + qty)
  }
  const missing = ([id, want]: readonly [string, Qty]): Qty =>
    want - (given.get(id) ?? 0)

  let left = total
  let open = Array.from(wants)
    .filter((entry) => missing(entry) > 0)
    .sort(([a], [b]) => (a < b ? -1 : 1))
  while (left > 0 && open.length > 0) {
    const each = Math.floor(left / open.length)
    if (each === 0) {
      const first = place % open.length
      const inTurn = [...open.slice(first), ...open.slice(0, first)]
      for (const [id] of inTurn.slice(0, left)) give(id, 1)
      break
    }
    for (const entry of open) {
      const qty = Math.min(each, missing(entry))
      give(entry[0], qty)
      left -= qty
    }
    open = open.filter((entry) => missing(entry) > 0)
  }
  return given
}

const countable = (qty: Qty): Qty =>
  Number.isSafeInteger(qty) && qty > 0 ? qty : 0

/** A number that follows from the text alone and lands anywhere, so that over many signals everybody is first equally often. */
function placeOf(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++)
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b)
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35)
  return (hash ^ (hash >>> 16)) >>> 0
}
