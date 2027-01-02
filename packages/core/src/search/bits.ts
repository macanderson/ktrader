/**
 * Sets of rows as bitmaps, one bit for each row of `Looks`. A condition is worked out
 * once and then reused by every rule that has it: putting conditions together is one
 * "and" over some 20,000 words for a year of 15-minute markets.
 */
export type Bits = Uint32Array

export const bitsFor = (rows: number): Bits =>
  new Uint32Array((rows + 31) >>> 5)

export function setBit(bits: Bits, row: number): void {
  const word = row >>> 5
  bits[word] = (bits[word] ?? 0) | (1 << (row & 31))
}

export const hasBit = (bits: Bits, row: number): boolean =>
  (((bits[row >>> 5] ?? 0) >>> (row & 31)) & 1) === 1

/** The rows that are in all of the sets, written into `out`. */
export function intersect(out: Bits, sets: readonly Bits[]): Bits {
  const [first, ...others] = sets
  if (!first) throw new Error("There is nothing to put together.")
  out.set(first)
  for (const set of others)
    for (let word = 0; word < out.length; word++)
      out[word] = (out[word] ?? 0) & (set[word] ?? 0)
  return out
}

/** Takes both rows of a look out when both are in the set: a rule that wants both sides wants none. */
export function dropBothSides(bits: Bits): Bits {
  for (let word = 0; word < bits.length; word++) {
    const some = bits[word] ?? 0
    const both = some & (some >>> 1) & 0x55555555
    if (both !== 0) bits[word] = some & ~(both | (both << 1))
  }
  return bits
}

export function countBits(bits: Bits): number {
  let count = 0
  for (const word of bits) {
    let x = word - ((word >>> 1) & 0x55555555)
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
    count += Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24
  }
  return count
}

/** How many rows two sets share. */
export function countShared(a: Bits, b: Bits): number {
  let count = 0
  for (let word = 0; word < a.length; word++) {
    const both = (a[word] ?? 0) & (b[word] ?? 0)
    if (both === 0) continue
    let x = both - ((both >>> 1) & 0x55555555)
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
    count += Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24
  }
  return count
}

/** Calls `each` with every row of the set, in order. */
export function forEachRow(bits: Bits, each: (row: number) => void): void {
  for (let word = 0; word < bits.length; word++) {
    let left = bits[word] ?? 0
    while (left !== 0) {
      const low = left & -left
      each(word * 32 + (31 - Math.clz32(low)))
      left ^= low
    }
  }
}
