/** The rules on trial on the Shepherd page: what `candidates_list` answers, as it is. */
import { getDocuments } from "@ktrader/db"

import {
  type CandidatesContext,
  type CandidatesPage,
  candidatesPage,
} from "../../server/capabilities/candidates-read"
import { requireViewerPage } from "../owner"

/** Rules on one page. */
const MOST = 10

/** From the page's address. Anything that is no place in the list means the newest. */
export function rulesBeforeOf(
  before: string | readonly string[] | undefined
): number | null {
  if (typeof before !== "string" || !/^\d{1,9}$/.test(before)) return null
  // Before the first rule there is none.
  return Number(before) >= 2 ? Number(before) : null
}

/** For the request at hand. Null when the account does not include what `candidates_list` asks for. */
export async function requestCandidates(): Promise<CandidatesContext | null> {
  const viewer = await requireViewerPage("backtest")
  return (
    viewer && {
      tools: { store: getDocuments(), now: () => Date.now() },
      caller: "person",
    }
  )
}

export const readCandidates = (
  before: number | null,
  context: CandidatesContext
): Promise<CandidatesPage> => candidatesPage({ before, most: MOST }, context)
