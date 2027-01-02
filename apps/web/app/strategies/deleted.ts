/**
 * The strategies that the owner deleted. One goes from every list to pick from: the
 * Strategies page, the Backtest page, the pages of the contract types, the setups, the
 * proposals and the editor of a bot's strategies. Nothing else changes: a bot that trades
 * it goes on, what it made stays recorded, and the nights go on testing a version of the
 * catalog, so its results are up to date when it is put back.
 *
 * A strategy is known by the `bodyHash` of its rule. A rule that the owner saved goes from
 * the database too, and then it cannot be put back.
 */
import type { Rule } from "@ktrader/core"
import { versionName, versionOf } from "@ktrader/core/strategy/catalog"
import {
  deleteRule,
  type DocumentStore,
  type JsonDocument,
  jsonDocument,
  listRules,
  updateDocument,
  type Viewer,
} from "@ktrader/db"
import { tenantFolder } from "@ktrader/db/tenant-documents"
import { isId, isMoment, isText, listOf, shape } from "@ktrader/db/check"

import type { Answer, BotTools } from "../api/bot/service"
import { hashOf } from "./hash"
import { isStrategyRef, ruleOf, type StrategyRef } from "./names"

export interface DeletedStrategy {
  hash: string
  /** What it was called on the page. */
  name: string
  deletedTs: number
  /** Whether it was a rule that the owner had saved. */
  wasSaved: boolean
}

interface DeletedRecord {
  strategies: DeletedStrategy[]
}

/** What a request to delete strategies, or to put them back, has to be. The catalog has fewer than 100. */
export const strategiesAsked = shape<{ strategies: StrategyRef[] }>({
  strategies: (value): value is StrategyRef[] =>
    listOf(isStrategyRef)(value) && value.length > 0 && value.length <= 100,
})

const isRecord = shape<DeletedRecord>({
  strategies: listOf(
    shape<DeletedStrategy>({
      hash: isId,
      name: isText,
      deletedTs: isMoment,
      wasSaved: (value): value is boolean => typeof value === "boolean",
    })
  ),
})

const deletedDocument = (viewer: Viewer): JsonDocument<DeletedRecord> =>
  jsonDocument(`${tenantFolder("strategies", viewer)}deleted.json`, (saved) =>
    isRecord(saved) ? saved : null
  )

/** None while nothing was deleted. Rejects when file storage does not answer. */
export const readDeletedStrategies = async (
  store: DocumentStore,
  viewer: Viewer
): Promise<DeletedStrategy[]> =>
  (await deletedDocument(viewer).load(store)).value?.strategies ?? []

type Tools = Pick<BotTools, "viewer" | "store" | "openDb" | "now">

interface Meant {
  ref: StrategyRef
  hash: string
  name: string
  rule: Rule
}

const SAVED = "saved:"
const savedId = (ref: StrategyRef): string | null =>
  ref.startsWith(SAVED) ? ref.slice(SAVED.length) : null

const NOT_THERE: Answer<never> = {
  ok: false,
  status: 404,
  refusal: {
    reason: "no_such_strategy",
    error:
      "One of these strategies is not there any more. Load the page again.",
  },
}

const NO_DATABASE: Answer<never> = {
  ok: false,
  status: 503,
  refusal: {
    reason: "no_database",
    error: "No database is connected, so there are no saved rules.",
  },
}

/** What stands behind the names. Refuses when one of them names nothing, and changes nothing. */
export async function strategiesMeant(
  refs: readonly StrategyRef[],
  { viewer, openDb }: Pick<Tools, "viewer" | "openDb">
): Promise<Answer<Meant[]>> {
  const isSaved = refs.some((ref) => savedId(ref) !== null)
  const db = isSaved ? await openDb() : null
  if (isSaved && !db) return NO_DATABASE
  const saved = db ? await listRules(db, viewer) : []
  const meant: Meant[] = []
  for (const ref of new Set(refs)) {
    const rule = await ruleOf(ref, { viewer, openDb })
    const hash = rule && hashOf(rule)
    if (!rule || hash === null) return NOT_THERE
    const own = saved.find(({ id }) => id === savedId(ref))
    const version = versionOf(rule)
    const name =
      own?.name ?? (version ? versionName(version) : "A rule of your own")
    meant.push({ ref, hash, name, rule })
  }
  return { ok: true, value: meant }
}

export async function deleteStrategies(
  refs: readonly StrategyRef[],
  tools: Tools
): Promise<Answer<{ deleted: string[] }>> {
  const { viewer, store, openDb, now } = tools
  const meant = await strategiesMeant(refs, tools)
  if (!meant.ok) return meant
  // A saved copy of a version of the catalog is not that version.
  const added = meant.value
    .filter(({ ref, rule }) => savedId(ref) === null || !versionOf(rule))
    .map(({ ref, hash, name }) => ({
      ...{ hash, name, deletedTs: now(), wasSaved: savedId(ref) !== null },
    }))
  if (added.length > 0)
    await updateDocument(store, deletedDocument(viewer), (before) => ({
      strategies: [
        ...(before?.strategies ?? []).filter(
          ({ hash }) => !added.some((one) => one.hash === hash)
        ),
        ...added,
      ],
    }))
  // Last: while this fails, the rule is still listed and can be deleted again.
  const db = await openDb()
  for (const { ref } of meant.value) {
    const id = savedId(ref)
    if (db && id !== null) await deleteRule(db, viewer, id)
  }
  return { ok: true, value: { deleted: meant.value.map(({ name }) => name) } }
}

/** Puts strategies back into every list. One that was not deleted stays as it is. */
export async function restoreStrategies(
  refs: readonly StrategyRef[],
  tools: Tools
): Promise<Answer<{ restored: string[] }>> {
  const meant = await strategiesMeant(refs, tools)
  if (!meant.ok) return meant
  const hashes = new Set(meant.value.map(({ hash }) => hash))
  await updateDocument(
    tools.store,
    deletedDocument(tools.viewer),
    (before) =>
      before && {
        strategies: before.strategies.filter(({ hash }) => !hashes.has(hash)),
      }
  )
  return { ok: true, value: { restored: meant.value.map(({ name }) => name) } }
}
