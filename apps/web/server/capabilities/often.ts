import { getDocuments } from "@ktrader/db"

import { sharedLimiter } from "../limits"

const oftenAt = (name: string) =>
  sharedLimiter({
    name,
    most: 120,
    withinMs: 60_000,
    now: () => Date.now(),
    store: getDocuments,
  })

/**
 * An agent in a loop is stopped here. MCP has a token of its own and counts for itself, so
 * such an agent does not hold up the command line, and the other way round.
 * The lists count for themselves too: the command line reads one before each call.
 */
export const programsOften = oftenAt("programs")
export const mcpOften = oftenAt("mcp")
export const listsOften = oftenAt("lists")
