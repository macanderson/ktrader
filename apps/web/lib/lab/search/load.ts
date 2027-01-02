/** What the Search page of the Lab shows: what `search_read` answers, with its times as numbers. */
import { readSearch, type SearchSummary } from "@ktrader/live/search/summary"

import type { LabContext } from "@/lib/lab/experiments/load"
import { logError } from "@/server/log"

/** Null when it cannot be read. */
export const readLabSearch = ({
  store,
  now,
}: LabContext): Promise<{ search: SearchSummary | null }> =>
  readSearch(store, now).then(
    (search) => ({ search }),
    (error: unknown) => {
      logError("reading the search for strategies", error)
      return { search: null }
    }
  )
