import { getDocuments } from "@ktrader/db"

import { sharedLimiter } from "../limits"

/** Shared by the ways in for programs. An agent in a loop is stopped here. */
export const programsOften = sharedLimiter({
  name: "programs",
  most: 120,
  withinMs: 60_000,
  now: () => Date.now(),
  store: getDocuments,
})
