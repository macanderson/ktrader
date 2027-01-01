/** A short name for a value, the same however its keys are ordered. */
export function hashOf(value: object): string {
  const text = JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object"
      ? Object.fromEntries(
          Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1))
        )
      : inner
  )
  return cyrb53(text)
}

/** cyrb53: small, quick and 53 bits long, so two rules do not end up with the same one by chance. */
function cyrb53(text: string): string {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    a = Math.imul(a ^ code, 2_654_435_761)
    b = Math.imul(b ^ code, 1_597_334_677)
  }
  const mixed = (x: number, y: number): number =>
    Math.imul(x ^ (x >>> 16), 2_246_822_507) ^
    Math.imul(y ^ (y >>> 13), 3_266_489_909)
  a = mixed(a, b)
  b = mixed(b, a)
  const number = 4_294_967_296 * (2_097_151 & b) + (a >>> 0)
  return number.toString(16).padStart(14, "0")
}

/**
 * `work`, done once for each object and then remembered as long as the object lives. For what
 * names a rule: the bots ask for the names of their rules at every look, many times a second.
 * Only for values that nobody changes in place, as no rule ever is.
 */
export function onceForEach<T extends object, R>(
  work: (value: T) => R
): (value: T) => R {
  const known = new WeakMap<T, { result: R }>()
  return (value) => {
    const seen = known.get(value)
    if (seen) return seen.result
    const result = work(value)
    known.set(value, { result })
    return result
  }
}
