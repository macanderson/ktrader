/**
 * Where the Journal and the Lab read from: the deployment's
 * own stores, or a named stand-in for the browser tests.
 *
 * A stand-in is only ever read when the server was started with
 * `KTRADER_SAMPLE_RECORDS=1`, never on Vercel, and then only for a request
 * that asks for one by name in a cookie. Everything else reads the real stores.
 */
import { type Db, type DocumentStore, type Viewer } from "@ktrader/db"
import type { Caller } from "@ktrader/live/jobs/seal"
import { cookies } from "next/headers"

import { signalsFor, storageOf } from "../../server/storage"
import { requireUserPage } from "../owner"

export interface Sources {
  /** The stand-in that is read, by name. Null for the deployment's own stores. */
  sample: string | null
  /** Epoch ms. A stand-in has a clock of its own. */
  now: number
  viewer: Viewer
  /** An agent gets nothing of the sealed weeks (`@ktrader/live/jobs/seal`). */
  caller: Caller
  store: DocumentStore
  /** Null when no database is connected. Rejects when there is one that cannot be reached. */
  openDb: () => Promise<Db | null>
}

/** The cookie a browser test names its stand-in with. */
export const SAMPLE_COOKIE = "ktrader-sample"

/** Whether this server may read stand-ins at all. */
export const samplesAllowed = (
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean => env.KTRADER_SAMPLE_RECORDS === "1" && !env.VERCEL

/** The stores by name: null for the deployment's own, with ktrader's signals when `viewer` may see them. */
export async function openSources(
  sample: string | null,
  viewer: Viewer
): Promise<Sources> {
  if (sample === null)
    return {
      sample,
      now: Date.now(),
      caller: "person",
      ...((await signalsFor(viewer)) ?? storageOf(viewer)),
    }
  if (!samplesAllowed())
    throw new Error("This server does not read stand-in records.")
  // Loaded here and nowhere else, so that an ordinary server never runs any of it.
  const { sampleSources } = await import("../../e2e/journal-lab-samples")
  return sampleSources(sample)
}

/**
 * The permanent journal: Postgres, and the file storage that its old days are packed in.
 * What is kept between requests reads this and no more: it may not know who is asking.
 */
export type Permanent = Pick<Sources, "store" | "openDb" | "caller">

/**
 * The stores for the request at hand, for whoever is signed in: anybody else is sent
 * to the sign-in page. Call `await connection()` first.
 */
export async function requestSources(): Promise<Sources> {
  const viewer = await requireUserPage()
  if (!samplesAllowed()) return openSources(null, viewer)
  return openSources(
    (await cookies()).get(SAMPLE_COOKIE)?.value ?? null,
    viewer
  )
}

const QUARTER_HOUR = 15 * 60_000

/**
 * The start of the quarter of an hour that `now` is in. Postgres only gets new
 * rows that often, so what was read from it is kept for the rest of the quarter.
 * The sealed weeks end on such a boundary.
 */
export const quarterOf = (now: number): number =>
  Math.floor(now / QUARTER_HOUR) * QUARTER_HOUR
