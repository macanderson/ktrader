/**
 * Brings the record from before the experiment registry into it: studies that were done and
 * written down in files of the private data repository. Every row gets a mark with its file,
 * line and day (`ExperimentImport`), so that nobody takes it for a fresh registration.
 *
 * It only adds. Sent twice it changes nothing the second time, and it never touches an
 * experiment that was registered, nor the words of one that is there.
 *
 * What it brings in has no plan: nobody wrote one down before the result. It takes a plan,
 * readings and steps afterwards like any other.
 */
import {
  type Experiment,
  experimentFingerprint,
  type ExperimentImport,
} from "@ktrader/core/experiments"
import { and, eq, inArray, or } from "drizzle-orm"

import type { Db } from "./client"
import { type NoExperimentRegistry, orNoRegistry } from "./experiments"
import { accountOf, ensureUser } from "./row-owner"
import { experiments, experimentsWithoutPlan } from "./schema"
import type { Viewer } from "./viewer"

/** One of the old record, as it was written. */
export type OldExperiment = Pick<
  Experiment,
  | "id"
  | "title"
  | "question"
  | "hypothesis"
  | "subject"
  | "variation"
  | "data"
  | "status"
  | "verdict"
  | "result"
  | "luck"
  | "links"
> & { imported: ExperimentImport }

/** The mark for an experiment of the old record that the registry has already, without one. */
export interface OldMark {
  id: string
  imported: ExperimentImport
}

export interface OldRecord {
  experiments: readonly OldExperiment[]
  marks: readonly OldMark[]
}

/** Why none of it is brought in, with the ids that it is about. */
export interface ImportProblem {
  kind: "id_taken" | "tested_already" | "registered" | "no_experiment" | "twice"
  ids: string[]
}

export interface ImportPlan {
  added: OldExperiment[]
  marked: OldMark[]
  /** How many are there already, with the same mark. */
  known: number
}
export type ImportAnswer =
  { ok: true; plan: ImportPlan } | { ok: false; problem: ImportProblem }

const sameMark = (a: ExperimentImport, b: ExperimentImport): boolean =>
  a.file === b.file && a.line === b.line

async function planOf(
  db: Db,
  { userId }: Viewer,
  { experiments: old, marks }: OldRecord
): Promise<ImportAnswer> {
  const wrong = (
    kind: ImportProblem["kind"],
    ids: string[]
  ): ImportAnswer | null =>
    ids.length === 0 ? null : { ok: false, problem: { kind, ids } }

  const sent = [...old, ...marks].map(({ id }) => id)
  const prints = new Map(old.map((one) => [one.id, experimentFingerprint(one)]))
  const again = old.filter(
    ({ id }, at) =>
      [...prints.values()].indexOf(prints.get(id) ?? "") !== at ||
      sent.indexOf(id) !== sent.lastIndexOf(id)
  )
  const studies = [...old, ...marks].flatMap(({ imported }) =>
    imported.partOf === undefined ? [] : [imported.partOf]
  )
  const rows = await db
    .select({
      id: experiments.id,
      fingerprint: experiments.fingerprint,
      imported: experiments.imported,
      registeredBy: experiments.registeredBy,
    })
    .from(experiments)
    .where(
      and(
        eq(experiments.userId, userId),
        or(
          inArray(experiments.id, [...sent, ...studies]),
          inArray(experiments.fingerprint, [...prints.values()])
        )
      )
    )
  const row = new Map(rows.map((one) => [one.id, one]))
  const isKnown = ({ id, imported }: OldMark): boolean => {
    const there = row.get(id)?.imported
    return there != null && sameMark(there, imported)
  }
  const added = old.filter((one) => !isKnown(one))
  const marked = marks.filter((one) => !isKnown(one))
  const idsOf = (list: readonly { id: string }[]) => list.map(({ id }) => id)
  return (
    wrong("twice", idsOf(again)) ??
    wrong("id_taken", idsOf(added.filter(({ id }) => row.has(id)))) ??
    wrong(
      "tested_already",
      idsOf(
        added.filter(({ id }) =>
          rows.some(({ fingerprint }) => fingerprint === prints.get(id))
        )
      )
    ) ??
    wrong("no_experiment", idsOf(marked.filter(({ id }) => !row.has(id)))) ??
    wrong(
      "no_experiment",
      studies.filter((id) => !row.has(id) && !sent.includes(id))
    ) ??
    wrong(
      "registered",
      idsOf(
        marked.filter(({ id }) => {
          const there = row.get(id)
          return there?.registeredBy != null || there?.imported != null
        })
      )
    ) ?? {
      ok: true,
      plan: {
        added,
        marked,
        known: sent.length - added.length - marked.length,
      },
    }
  )
}

/** What an import would do. It only reads. */
export const planImport = (
  db: Db,
  viewer: Viewer,
  record: OldRecord
): Promise<ImportAnswer | NoExperimentRegistry> =>
  orNoRegistry(planOf(db, viewer, record))

const dayOf = ({ date }: ExperimentImport): number => Date.parse(date)

/** Brings all of it in, or nothing when something stands in the way. */
export const importExperiments = (
  db: Db,
  viewer: Viewer,
  record: OldRecord,
  now: number
): Promise<ImportAnswer | NoExperimentRegistry> =>
  orNoRegistry(
    db.transaction(async (tx) => {
      const answer = await planOf(tx, viewer, record)
      if (!answer.ok) return answer
      const { added, marked } = answer.plan
      if (added.length > 0) {
        await ensureUser(tx, viewer)
        // Without the plan, so that it works before migration 0017 too.
        await tx.insert(experimentsWithoutPlan()).values(
          added.map((one) => ({
            ...one,
            fingerprint: experimentFingerprint(one),
            createdTs: dayOf(one.imported),
            updatedTs: now,
            userId: viewer.userId,
            accountId: accountOf(viewer),
          }))
        )
      }
      for (const { id, imported } of marked)
        await tx
          .update(experiments)
          .set({ imported, createdTs: dayOf(imported), updatedTs: now })
          .where(
            and(eq(experiments.userId, viewer.userId), eq(experiments.id, id))
          )
      return answer
    })
  )
