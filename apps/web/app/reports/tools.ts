/**
 * What the Reports page and its two addresses have in common: the database and the read key of
 * the tenant that asks, and for a browser test a made-up ledger by name in a cookie
 * (`e2e/reports-samples.ts`, only on a server that was started with `KTRADER_SAMPLE_RECORDS=1`).
 */
import type { TenantStorage } from "@ktrader/db"
import type { Caller } from "@ktrader/live/jobs/seal"
import { cookies } from "next/headers"

import { readKeyOf } from "../../server/read-key"
import { SAMPLE_COOKIE, samplesAllowed } from "../journal/sources"

import type { StatementTools } from "./load"

/** The names of the statement's stand-ins all begin like this. */
const SAMPLE_PREFIX = "reports-"

/** @param storage What `storageOf` gave for whoever asks. */
export async function statementTools(
  { viewer, store, openDb }: TenantStorage,
  /** Who reads: an agent gets no price of a market that is kept for a test. */
  caller: Caller
): Promise<StatementTools> {
  const tools = {
    ...{ viewer, store, openDb, caller },
    now: () => Date.now(),
    key: () => readKeyOf(viewer),
  }
  const name = samplesAllowed()
    ? ((await cookies()).get(SAMPLE_COOKIE)?.value ?? null)
    : null
  if (!name?.startsWith(SAMPLE_PREFIX)) return tools
  // Loaded here and nowhere else, so that an ordinary server never runs any of it.
  const { sampleLedger, samplePaperLedger } =
    await import("../../e2e/reports-samples")
  const now = tools.now()
  return {
    ...tools,
    sample: {
      real: sampleLedger(name, now),
      paper: samplePaperLedger(name, now),
    },
  }
}
