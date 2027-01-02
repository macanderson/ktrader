/**
 * Takes the strategies of the code catalog into the store (ADR 0014: "Postgres with the code
 * catalog imported"), with the ids, the numbers and the hashes that bots, orders and results
 * name. The hourly job `track` calls it, so a version that is new in the code is in the store
 * an hour after it is live, and nobody has to remember it.
 *
 * It only adds, and adds nothing the second time. What the store has already stays as it is:
 * a version that was withdrawn and a strategy that was retired there stay so. Bots and the
 * nightly tests still read the code catalog, so nothing here reaches one.
 */
import {
  CONTRACT_TYPES,
  type CatalogStrategy,
  type CatalogVersion,
} from "@ktrader/core/strategy/catalog"
import { toBody } from "@ktrader/core/strategy/body"
import { catalogDay } from "@ktrader/core/strategy/catalog-days"
import { and, eq, sql } from "drizzle-orm"

import type { Db } from "./client"
import { unlessMissing } from "./refusals"
import { experiments } from "./schema"
import {
  addStrategyVersion,
  linkExperimentStrategy,
  listExperimentStrategies,
  listStrategies,
  NO_STRATEGY_STORE,
  type NoStrategyStore,
  publishStrategyVersion,
  registerStrategy,
} from "./strategies"
import type { Viewer } from "./viewer"

export interface CatalogTaken {
  /** The ids of the versions that were added. */
  added: string[]
  /** How many experiments were linked to the version that they said came out of them. */
  linked: number
  /**
   * What the store cannot take, a sentence each: it has another rule under the same id, or the
   * same rule under another one. The code counts, because bots trade it.
   */
  differs: string[]
}

/** Who wrote a version that came from the code. */
export const FROM_CATALOG = "catalog"

const contractTypeOf = ({ rule }: CatalogVersion): string =>
  CONTRACT_TYPES[rule.market]

async function takeStrategy(
  db: Db,
  viewer: Viewer,
  { id, name, note, versions }: CatalogStrategy,
  stored: ReadonlyMap<string, string>,
  now: number
): Promise<Pick<CatalogTaken, "added" | "differs">> {
  const added: string[] = []
  const first = versions[0]
  if (!first) return { added, differs: [] }
  const dayOf = (version: CatalogVersion) => catalogDay(version.id) ?? now
  // One that is there already is left as it is: an agent can have said more of it since.
  await registerStrategy(
    db,
    viewer,
    {
      ...{ id, name, thesis: note, payer: null, originExperimentId: null },
      contractTypeId: contractTypeOf(first),
    },
    dayOf(first)
  )
  for (const version of versions) {
    const hash = stored.get(version.id)
    if (hash === version.hash) continue
    if (hash !== undefined)
      return {
        added,
        differs: [
          `${version.id} is another rule in the store than in the code. Bots trade the one of the code.`,
        ],
      }
    const answer = await addStrategyVersion(db, viewer, id, {
      body: toBody(version.rule, contractTypeOf(version)),
      ...{ name: version.name, note: version.note },
      ...{ parentVersionId: null, by: FROM_CATALOG },
    })
    if (answer === NO_STRATEGY_STORE) return { added, differs: [] }
    if (!answer.added)
      return {
        added,
        differs: [
          answer.problem === "same_body"
            ? `${version.id} of the code is in the store as ${answer.version.id}.`
            : `${version.id} could not be taken into the store: ${answer.problem}.`,
        ],
      }
    // A number of its own is given in order, so this is a catalog whose versions are not.
    if (answer.version.id !== version.id)
      throw new Error(
        `The store called ${version.id} of the catalog ${answer.version.id}.`
      )
    await publishStrategyVersion(db, viewer, version.id, dayOf(version))
    added.push(version.id)
  }
  return { added, differs: [] }
}

/** Experiments that said which version followed from them, before there was one to link. */
async function linkFollowed(
  db: Db,
  viewer: Viewer,
  versionIds: ReadonlySet<string>
): Promise<number> {
  const rows = await db
    .select({
      experimentId: experiments.id,
      versionId: sql<string>`${experiments.followed} ->> 'what'`,
    })
    .from(experiments)
    .where(
      and(
        eq(experiments.userId, viewer.userId),
        sql`${experiments.followed} ->> 'kind' = 'version'`
      )
    )
  let linked = 0
  for (const { experimentId, versionId } of rows) {
    if (!versionIds.has(versionId)) continue
    const links = await listExperimentStrategies(db, viewer, { experimentId })
    if (
      links === NO_STRATEGY_STORE ||
      links.some((link) => link.versionId === versionId)
    )
      continue
    const role = "produced"
    await linkExperimentStrategy(db, viewer, { experimentId, versionId, role })
    linked += 1
  }
  return linked
}

/** All of a strategy is taken, or nothing of it when something breaks. */
export const takeStrategyCatalog = (
  db: Db,
  viewer: Viewer,
  catalog: readonly CatalogStrategy[],
  now: number
): Promise<CatalogTaken | NoStrategyStore> =>
  unlessMissing(
    (async () => {
      const there = await listStrategies(db, viewer)
      if (there === NO_STRATEGY_STORE) return there
      const stored = new Map(
        there
          .flatMap(({ versions, unreadable }) => [...versions, ...unreadable])
          .map(({ id, contentHash }) => [id, contentHash])
      )
      const taken: CatalogTaken = { added: [], linked: 0, differs: [] }
      for (const one of catalog) {
        if (one.versions.every(({ id, hash }) => stored.get(id) === hash))
          continue
        const { added, differs } = await db.transaction((tx) =>
          takeStrategy(tx, viewer, one, stored, now)
        )
        taken.added.push(...added)
        taken.differs.push(...differs)
      }
      taken.linked = await linkFollowed(
        db,
        viewer,
        new Set([...stored.keys(), ...taken.added])
      )
      return taken
    })(),
    NO_STRATEGY_STORE
  )
