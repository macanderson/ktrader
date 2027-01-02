/**
 * How old the market's events were when a thread of the bot had them, one line of JSON for each hour and
 * thread (`AgeRecord` of `packages/core/src/records/event-ages.ts`):
 * `bot/<owner>/event-ages/<yyyy-mm-dd>/<hh-mm-ss.mmm>.jsonl`, in UTC. `bot-line-files.ts` has the form.
 * `apps/bot/src/age-log.ts` writes them: only for threads with bots on paper alone.
 *
 * The folder is the tenant's and not one bot's: a thread runs several.
 *
 * For readers: the counts of a series are a summary of its markets' data, and some are under the test of
 * January. `event_ages_read` leaves those out for an agent, so read through it.
 */
import { readAgeRecord } from "@ktrader/core/records/event-ages"
import type { AgeRecord } from "@ktrader/core/records/event-ages"

import type { DocumentStore } from "./blob"
import { lineFile, lineFiles, readLines, type Span } from "./bot-line-files"
import type { Viewer } from "./viewer"
import { tenantFolder } from "./tenant-documents"

const folderOf = (viewer: Viewer): string =>
  `${tenantFolder("bot", viewer)}event-ages/`

/** The file that is saved at this moment. */
export const eventAgesFileOf = (viewer: Viewer, savedTs: number): string =>
  lineFile(folderOf(viewer), savedTs)

/** The records of the hours that start from `fromTs` until just before `toTs`. A damaged line is left out. */
export async function readEventAges(
  store: DocumentStore,
  viewer: Viewer,
  span: Span
): Promise<AgeRecord[]> {
  const names = await lineFiles(store, folderOf(viewer), span)
  return readLines(store, names, (line) => {
    const record = readAgeRecord(line)
    return record && record.hourTs >= span.fromTs && record.hourTs < span.toTs
      ? record
      : null
  })
}
