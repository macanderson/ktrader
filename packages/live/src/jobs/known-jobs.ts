/**
 * Since when each job is known: the end of the first run of any job, in the first version that
 * has the job. A job that is new has no run until its first turn, and `/api/jobs/health` would
 * call it late at once after every deploy that brings one. With this it has as long for its first
 * good run as between two of them (`LATE_AFTER_MS`), and is late after that like any other.
 *
 * `saveRun` writes it, so a job is known a minute after the deploy at the latest: the minute job
 * ends then. When no job ends a run any more, the minute job is late and says so.
 */
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import { isMoment, recordOf } from "@ktrader/db/check"

/** When each job was first known, by its name. Names that this version does not have stay. */
export type KnownJobs = Readonly<Record<string, number>>

const isKnown = recordOf(isMoment)
const document: JsonDocument<KnownJobs> = jsonDocument(
  "jobs/known.json",
  (saved) => (isKnown(saved) ? saved : null)
)

/** Adds those of `jobs` that are not known yet. A damaged document begins again. */
export const knowJobs = (
  store: DocumentStore,
  jobs: readonly string[],
  now: number
): Promise<void> =>
  updateDocument(store, document, (saved) => {
    const added = jobs.filter((job) => !Object.hasOwn(saved ?? {}, job))
    return added.length === 0
      ? null
      : { ...saved, ...Object.fromEntries(added.map((job) => [job, now])) }
  })

/** Empty when nobody wrote it yet, and when it is damaged. */
export const readKnownJobs = async (store: DocumentStore): Promise<KnownJobs> =>
  (await document.load(store)).value ?? {}
