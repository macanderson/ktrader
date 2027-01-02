/**
 * What the Backtest page and its routes have in common: the storage of this deployment and
 * who is asking. The decisions are in `lib/backtest/server/service.ts`, and how a route
 * checks a request and answers it is in `server/http.ts`.
 */
import { randomUUID } from "node:crypto"

import type { Viewer } from "@ktrader/db"

import type { BacktestTools } from "@/lib/backtest/server/service"

import { storageOf } from "../../../server/storage"
import { requireUserPage } from "../../owner"

/**
 * The storage for the request at hand, which is that of the tenant who asks. A route passes
 * on whom it let in. A page passes nobody, and then it is whoever is signed in: anybody else
 * is sent to the sign-in page.
 */
export async function backtestTools(
  knownViewer?: Viewer
): Promise<BacktestTools> {
  const { viewer, store, openDb } = storageOf(
    knownViewer ?? (await requireUserPage())
  )
  return {
    store,
    database: openDb,
    viewer,
    caller: "person",
    now: () => Date.now(),
    newId: randomUUID,
  }
}
