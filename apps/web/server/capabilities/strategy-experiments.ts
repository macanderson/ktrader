/**
 * The experiments that stand beside the versions of a strategy, as `strategy_history_read`,
 * `strategy_catalog` and the Lab's page of a strategy tell them. Of one that is kept from the
 * caller neither its verdict nor what it says of the version is told.
 */
import type {
  Experiment,
  ExperimentStatus,
  ExperimentVerdict,
} from "@ktrader/core/experiments"
import type {
  ExperimentStrategy,
  ExperimentStrategyRole,
} from "@ktrader/core/strategy/record"
import {
  type Db,
  listExperimentStrategies,
  NO_EXPERIMENT_REGISTRY,
  NO_STRATEGY_STORE,
  type NoStrategyStore,
  readExperiment,
  type Viewer,
} from "@ktrader/db"
import type { Caller } from "@ktrader/live/jobs/seal"

import { firstLine } from "./experiments-read"
import { isSealedExperiment } from "./sealed-experiments"

/** What the seal leaves out of an experiment beside a version. */
const KEPT = ["role", "verdict", "result"]

export interface BesideVersion {
  id: string
  /** This and what follows is left out when the experiment itself is gone. */
  title?: string
  status?: ExperimentStatus
  role?: ExperimentStrategyRole
  verdict?: ExperimentVerdict | null
  /** Its first line. */
  result?: string | null
  /** What is kept from the caller. */
  withheld?: string[]
}

const beside = (
  { experimentId: id, role }: ExperimentStrategy,
  experiment: Experiment | undefined,
  caller: Caller
): BesideVersion => {
  if (experiment === undefined) return { id }
  const { title, status, verdict, result } = experiment
  return isSealedExperiment(experiment, caller)
    ? { id, title, status, withheld: KEPT }
    : { id, title, role, status, verdict, result: firstLine(result) }
}

async function experimentsOf(
  links: readonly ExperimentStrategy[],
  db: Db,
  viewer: Viewer
): Promise<Map<string, Experiment>> {
  const ids = [...new Set(links.map(({ experimentId }) => experimentId))]
  const found = await Promise.all(
    ids.map((id) => readExperiment(db, viewer, id))
  )
  return new Map(
    found.flatMap((one) =>
      one === null || one === NO_EXPERIMENT_REGISTRY ? [] : [[one.id, one]]
    )
  )
}

/** For every version of a strategy, by its id. One without an experiment is not in it. */
export async function experimentsBeside(
  db: Db,
  { viewer, caller }: { viewer: Viewer; caller: Caller },
  strategyId: string
): Promise<ReadonlyMap<string, BesideVersion[]> | NoStrategyStore> {
  const links = await listExperimentStrategies(db, viewer, { strategyId })
  if (links === NO_STRATEGY_STORE) return links
  const experiments = await experimentsOf(links, db, viewer)
  const told = new Map<string, BesideVersion[]>()
  for (const link of links) {
    const one = experiments.get(link.experimentId)
    const there = told.get(link.versionId) ?? []
    // One that is kept stands there once: the number of its links would tell their roles.
    const isKept = one === undefined || isSealedExperiment(one, caller)
    if (isKept && there.some(({ id }) => id === link.experimentId)) continue
    told.set(link.versionId, [...there, beside(link, one, caller)])
  }
  return told
}
