/**
 * What the Backtest page and its routes have in common: the storage of this deployment and
 * who is asking. The decisions are in `lib/backtest/server/service.ts`, and how a route
 * checks a request and answers it is in `server/http.ts`.
 */
import { randomUUID } from "node:crypto"

import { getDb, getDocuments, getViewer } from "@ktrader/db"
import type { Viewer } from "@ktrader/db"

import type { BacktestTools } from "@/lib/backtest/server/service"

import { requireOwnerPage } from "../../owner"

/**
 * The storage for the request at hand. A route passes on whom it let in. A page passes
 * nobody, and then only the owner gets it: anybody else is sent to the sign-in page.
 */
export async function backtestTools(
  knownViewer?: Viewer
): Promise<BacktestTools> {
  if (!knownViewer) await requireOwnerPage()
  return {
    store: getDocuments(),
    database: getDb,
    viewer: knownViewer ?? (await getViewer()),
    caller: "person",
    now: () => Date.now(),
    newId: randomUUID,
  }
}
