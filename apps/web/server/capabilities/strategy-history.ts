/**
 * `strategy_history_read`: a strategy of the store with its versions, the experiments for and
 * against each, and what each made. No result is stored with a version. Results come from
 * the readers of the Strategies page, found by the hash of the body, so a version and a rule
 * of the code catalog that trade the same show the same results.
 */
import { OVER_AFTER_MS } from "@ktrader/capabilities/approval"
import type { Experiment } from "@ktrader/core/experiments"
import { type StrategyBody, toRule } from "@ktrader/core/strategy/body"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import type {
  ExperimentStrategy,
  StrategyRecord,
  StrategyVersionRecord,
} from "@ktrader/core/strategy/record"
import {
  type Db,
  listExperimentStrategies,
  listStrategies,
  NO_EXPERIMENT_REGISTRY,
  NO_STRATEGY_STORE,
  readExperiment,
  readStrategyRecord,
} from "@ktrader/db"
import { sealedNote } from "@ktrader/live/jobs/seal"

import { readEverything, type StrategyRow } from "../../app/strategies/load"

import type { Answer } from "../http"
import { logError } from "../log"
import { firstLine, registryDb } from "./experiments-read"
import { type Context, type Readers, yes } from "./handler"
import { at, plainRule } from "./plain"
import { isSealedExperiment } from "./sealed-experiments"
import { shortResults } from "./strategies"
import { changesBetween } from "./store"
import { NO_STORE, noStrategy, noVersion, withdrew } from "./strategy-records"

/** The rule of a version with any size: neither its words here nor its hash go by the size. */
const ruleOf = (body: StrategyBody) =>
  toRule(body, { kind: "contracts", contracts: 1 })

/** A strategy in the list of all. */
const inALine = ({
  id,
  name,
  contractTypeId,
  retiredTs,
  ...one
}: StrategyRecord) => {
  const newest = one.versions.at(-1)
  return {
    ...{ id, name, contractTypeId },
    versions: one.versions.length + one.unreadable.length,
    newest: newest && { id: newest.id, name: newest.name },
    published: one.versions
      .filter((v) => v.publishedTs !== null && v.withdrawnTs === null)
      .map((v) => v.id),
    ...(retiredTs !== null && { retired: at(retiredTs) }),
  }
}

/** An experiment beside a version. Of one that is kept from agents neither its verdict nor what it says of the version is told. */
const beside = (
  { experimentId: id, role }: ExperimentStrategy,
  experiment: Experiment | undefined
) => {
  if (experiment === undefined) return { id }
  const { title, status, verdict, result } = experiment
  return isSealedExperiment(experiment, "agent")
    ? { id, title, status, withheld: ["role", "verdict", "result"] }
    : { id, title, role, status, verdict, result: firstLine(result) }
}

async function experimentsOf(
  links: readonly ExperimentStrategy[],
  db: Db,
  { viewer }: Context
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

/** The experiments beside a version. One that is kept from agents stands there once: the number of its links would tell their roles. */
const allBeside = (
  links: readonly ExperimentStrategy[],
  experiments: ReadonlyMap<string, Experiment>
) =>
  links
    .filter(({ experimentId }, n) => {
      const one = experiments.get(experimentId)
      return (
        (one !== undefined && !isSealedExperiment(one, "agent")) ||
        links.findIndex((link) => link.experimentId === experimentId) === n
      )
    })
    .map((link) => beside(link, experiments.get(link.experimentId)))

/**
 * Why a version was withdrawn. The table has the day alone, and the log of changes, from which
 * nothing is removed, has the call with its reason. Null when no command did it, and when the
 * log cannot be read: the rest of the history does not need it.
 */
async function whyWithdrawn(
  { id, withdrawnTs }: StrategyVersionRecord,
  { viewer, tools }: Context
): Promise<WhyWithdrawn> {
  if (withdrawnTs === null) return {}
  const from = withdrawnTs - OVER_AFTER_MS
  try {
    const calls = await changesBetween(tools.store, viewer, from, withdrawnTs)
    const why = calls.findLast(
      ({ capability, outcome }) =>
        capability === "strategy_retire" && outcome === withdrew(id)
    )?.input.why
    return { withdrawnWhy: typeof why === "string" ? why : null }
  } catch (error) {
    logError("reading why a version was withdrawn", error)
    return { withdrawnWhy: null, withdrawnWhyProblem: REASON_UNREAD }
  }
}

interface WhyWithdrawn {
  withdrawnWhy?: string | null
  withdrawnWhyProblem?: string
}
const REASON_UNREAD =
  "The log of changes could not be read, so nobody can tell here why this version was withdrawn. Ask again later."

const plainVersion = (
  version: StrategyVersionRecord,
  {
    links,
    experiments,
    row,
    withBody,
    why,
  }: {
    links: readonly ExperimentStrategy[]
    experiments: ReadonlyMap<string, Experiment>
    row: StrategyRow | undefined
    withBody: boolean
    why: WhyWithdrawn | undefined
  }
) => ({
  id: version.id,
  name: version.name,
  note: version.note,
  by: version.by,
  madeFrom: version.parentVersionId,
  published: at(version.publishedTs),
  withdrawn: at(version.withdrawnTs),
  ...why,
  inWords: plainRule(ruleOf(version.body)),
  ...(withBody && { body: version.body }),
  experiments: allBeside(
    links.filter(({ versionId }) => versionId === version.id),
    experiments
  ),
  /** Null for one that nobody tested or traded. */
  results: row ? shortResults(row) : null,
})

async function historyOf(
  strategy: StrategyRecord,
  { db, withBody }: { db: Db; withBody: boolean },
  context: Context
): Promise<Answer<unknown>> {
  const { viewer, tools } = context
  const links = await listExperimentStrategies(db, viewer, {
    strategyId: strategy.id,
  })
  if (links === NO_STRATEGY_STORE) return NO_STORE
  const [paper, real] = await Promise.all([
    tools.bot("paper"),
    tools.bot("real"),
  ])
  const origin = strategy.originExperimentId
  const [{ byHash, problems }, experiments, from, reasons] = await Promise.all([
    readEverything({ paper, real }),
    experimentsOf(links, db, context),
    origin === null ? null : readExperiment(db, viewer, origin),
    Promise.all(strategy.versions.map((one) => whyWithdrawn(one, context))),
  ])
  const isOriginKept =
    from !== null &&
    from !== NO_EXPERIMENT_REGISTRY &&
    isSealedExperiment(from, "agent")
  const { id, name, thesis, payer, contractTypeId } = strategy
  return yes({
    ...sealedNote(),
    ...{ id, name, thesis, payer, contractTypeId },
    // That a strategy came of an experiment tells how that one ended.
    ...(isOriginKept
      ? { withheld: ["originExperimentId"] }
      : { originExperimentId: origin }),
    registered: at(strategy.createdTs),
    retired: at(strategy.retiredTs),
    retiredWhy: strategy.retiredWhy,
    problems,
    versions: strategy.versions.map((version, n) =>
      plainVersion(version, {
        ...{ links, experiments, withBody },
        why: reasons[n],
        row: byHash.get(bodyHash(ruleOf(version.body))),
      })
    ),
    ...(strategy.unreadable.length > 0 && {
      unreadable: strategy.unreadable.map((one) => ({
        id: one.id,
        name: one.name,
        problems: one.problems,
      })),
    }),
  })
}

export const strategyHistoryReaders: Pick<Readers, "strategy_history_read"> = {
  async strategy_history_read({ id, bodies }, context) {
    const db = await registryDb(context)
    if (!db.ok) return db
    if (id === null) {
      const all = await listStrategies(db.value, context.viewer)
      return all === NO_STRATEGY_STORE
        ? NO_STORE
        : yes({ strategies: all.map(inALine) })
    }
    const strategyId = id.replace(/@.*/, "")
    const strategy = await readStrategyRecord(
      db.value,
      context.viewer,
      strategyId
    )
    if (strategy === NO_STRATEGY_STORE) return NO_STORE
    if (strategy === null) return noStrategy(strategyId)
    if (id === strategyId)
      return historyOf(strategy, { db: db.value, withBody: bodies }, context)
    // One version, with its body: those of a long history do not fit into one answer.
    const isMeant = (one: { id: string }) => one.id === id
    const versions = strategy.versions.filter(isMeant)
    const unreadable = strategy.unreadable.filter(isMeant)
    return versions.length + unreadable.length === 0
      ? noVersion(id)
      : historyOf(
          { ...strategy, versions, unreadable },
          { db: db.value, withBody: true },
          context
        )
  },
}
