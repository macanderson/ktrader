/**
 * Shares work out between machines by how long each piece takes, so that all of them end
 * at about the same time. The jobs of CI (.github/ci/plan.mjs), the bot's tests
 * (apps/bot/vitest.config.mjs) and the browser tests (apps/web/e2e/part.mjs) use it. Every
 * machine works out all of the shares and takes its own, so the same pieces and seconds have
 * to give the same shares everywhere.
 *
 * The seconds are measured now and then (.github/ci/measure.mjs). When they are out of date,
 * the shares are less even. No piece is ever in two shares, or in none.
 */

/**
 * The longest piece first, each to the share that has the least so far.
 *
 * @template T
 * @param {readonly T[]} pieces
 * @param {(piece: T) => { name: string, seconds: number }} of The name breaks a tie, so no two pieces may have the same one.
 * @param {number} count How many shares.
 * @param {number} [firstHas] Seconds that the first share is busy with something else.
 * @returns {T[][]} Every piece in one share. The longest comes first in each.
 */
export function shareOut(pieces, of, count, firstHas = 0) {
  if (!Number.isInteger(count) || count < 1)
    throw new Error(`There is no way to share work out between ${count}.`)
  const known = pieces.map((piece) => ({ piece, ...of(piece) }))
  const names = new Set(known.map(({ name }) => name))
  if (names.size !== known.length)
    throw new Error("Two pieces of work have the same name.")
  const shares = Array.from({ length: count }, (_, i) => ({
    seconds: i === 0 ? firstHas : 0,
    /** @type {T[]} */
    pieces: [],
  }))
  known.sort((a, b) => b.seconds - a.seconds || (a.name < b.name ? -1 : 1))
  for (const { piece, seconds } of known) {
    const least = shares.reduce((a, b) => (b.seconds < a.seconds ? b : a))
    least.seconds += seconds
    least.pieces.push(piece)
  }
  return shares.map((share) => share.pieces)
}

/** Reads "2/8", the second share of eight. @param {string | undefined} text */
export function partOf(text) {
  const [, index, count] = (/^(\d+)\/(\d+)$/.exec(text ?? "") ?? []).map(Number)
  if (!index || !count || index > count)
    throw new Error(
      `"${text}" names no share. Write "2/8" for the second of 8.`
    )
  return { index, count }
}
