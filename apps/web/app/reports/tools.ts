/**
 * What the Reports page and its two addresses have in common: who asks, the database, the
 * read key of this deployment, and for a browser test a made-up ledger by name in a cookie
 * (`e2e/reports-samples.ts`, only on a server that was started with `KTRADER_SAMPLE_RECORDS=1`).
 */
import { getDb } from "@ktrader/db"
import type { Viewer } from "@ktrader/db"
import { cookies } from "next/headers"

import { readKey } from "../api/cron/cron"
import { SAMPLE_COOKIE, samplesAllowed } from "../journal/sources"

import type { StatementTools } from "./load"

/** The names of the statement's stand-ins all begin like this. */
const SAMPLE_PREFIX = "reports-"

export async function statementTools(viewer: Viewer): Promise<StatementTools> {
  const tools = { viewer, openDb: getDb, now: () => Date.now(), readKey }
  const name = samplesAllowed()
    ? ((await cookies()).get(SAMPLE_COOKIE)?.value ?? null)
    : null
  if (!name?.startsWith(SAMPLE_PREFIX)) return tools
  // Loaded here and nowhere else, so that an ordinary server never runs any of it.
  const { sampleLedger } = await import("../../e2e/reports-samples")
  return { ...tools, sample: sampleLedger(name, tools.now()) }
}
