/** On its own, because pages use it too and `names.ts` reads the database. */
import type { Rule } from "@ktrader/core"
import { bodyHash } from "@ktrader/core/strategy/catalog"

/** Null for a rule from long ago that this version cannot read. */
export function hashOf(rule: Rule): string | null {
  try {
    return bodyHash(rule)
  } catch {
    return null
  }
}
