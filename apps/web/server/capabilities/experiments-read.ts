/**
 * The experiment registry as `experiments_list` and `experiment_read` answer it, and the
 * words that every experiment capability shares (`docs/agent.md`, "The experiment
 * registry"). It only reads. `experiments.ts` registers an experiment and writes down how
 * one stands, and `@ktrader/db/experiments` keeps the rows.
 */
import {
  type Experiment,
  type ExperimentLinks,
  type ExperimentReading,
  type ExperimentStep,
  type ExperimentVariation,
  standingJudge,
} from "@ktrader/core/experiments"
import type { ExperimentStrategy } from "@ktrader/core/strategy/record"
import type {
  Db,
  NoExperimentRegistry,
  SubjectCount,
  Viewer,
} from "@ktrader/db"
import {
  countExperimentLines,
  countExperiments,
  type ExperimentQuery,
  listExperiments,
  listExperimentSources,
  listExperimentStrategies,
  listReadings,
  listSteps,
  NO_EXPERIMENT_REGISTRY,
  NO_STRATEGY_STORE,
  readExperiment,
} from "@ktrader/db"
import type { Caller } from "@ktrader/live/jobs/seal"

import type { Answer } from "../http"
import { logError } from "../log"
import { givenBy } from "./given-commands"
import { type Context, no, type Readers, yes } from "./handler"
import { at } from "./plain"
import { isSealedExperiment, partsShownTo } from "./sealed-experiments"

/** What every experiment capability answers until migration 0016 is in the database. */
export const NO_REGISTRY: Answer<never> = no(
  503,
  NO_EXPERIMENT_REGISTRY,
  "The experiment registry is not in the database yet. It arrives with the next update of the backend."
)

const NO_DATABASE: Answer<never> = no(
  503,
  "no_database",
  "No database is connected, so there is no experiment registry."
)

/** The database that holds the registry, or why there is none. */
export async function registryDb({
  tools,
}: {
  tools: Pick<Context["tools"], "openDb">
}): Promise<Answer<Db>> {
  const db = await tools.openDb()
  return db ? yes(db) : NO_DATABASE
}

export const noExperiment = (id: string): Answer<never> =>
  no(
    404,
    "no_experiment",
    `There is no experiment called "${id}". experiments_list has every one.`
  )

/** The most of one line or one value in a list or in a sentence. Whoever wants it whole reads the experiment. */
const MOST_LETTERS = 240

export const clipped = (text: string, most = MOST_LETTERS): string =>
  text.length > most ? `${text.slice(0, most - 1)}…` : text

/** The first line of a text that says something. Null for no text. */
export function firstLine(text: string | null): string | null {
  if (text === null) return null
  const line = text.split("\n").find((one) => one.trim() !== "")
  return clipped(line?.trim() ?? "")
}

/** A variation in a sentence: `exit: bid<=65, delaySeconds: 1`. */
export const variationWords = (variation: ExperimentVariation): string =>
  Object.entries(variation)
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(", ") || "nothing"

/** The addresses of an experiment in a sentence. */
export const linkWords = (links: ExperimentLinks): string =>
  [
    links.issue,
    ...(links.pullRequests ?? []),
    links.notes,
    ...(links.runs ?? []),
  ]
    .filter((link) => link !== undefined)
    .join(", ") || "None"

/** Who registered it. Null for one of the old record: nobody did. */
const registrar = ({ registeredBy, imported }: Experiment): string | null =>
  imported === null ? givenBy(registeredBy ?? undefined) : null

/** An experiment as the list shows it: enough to tell whether it is worth reading. */
const short = (one: Experiment) => ({
  id: one.id,
  title: one.title,
  subject: one.subject,
  hypothesis: clipped(one.hypothesis),
  variation: one.variation,
  data: one.data,
  status: one.status,
  verdict: one.verdict,
  result: firstLine(one.result),
  luck: firstLine(one.luck),
  percentADay: one.percentADay,
  followed: one.followed,
  registered: at(one.createdTs),
  by: registrar(one),
  imported: one.imported,
  /** How often somebody asked to register it again. */
  repeats: one.repeats?.length ?? 0,
})
export type ShortExperiment = ReturnType<typeof short>

/** A reading without what its experiment says already, and with its times in words. */
const readingTold = ({
  experimentId: _,
  ts,
  addedTs,
  ...told
}: ExperimentReading) => ({ ...told, time: at(ts), added: at(addedTs) })
export type ToldReading = ReturnType<typeof readingTold>

const stepTold = ({ experimentId: _, doneTs, ...told }: ExperimentStep) => ({
  ...told,
  done: at(doneTs),
})
export type ToldStep = ReturnType<typeof stepTold>

type Shown = ReturnType<typeof partsShownTo<Experiment>>

/**
 * The versions that an experiment speaks for or against. Which of the two is part of its
 * result. Of a sealed one each version stands here once, however many links it has: their
 * number would tell which ones were there before somebody added another.
 */
const versionsBeside = (
  links: readonly ExperimentStrategy[],
  isSealed: boolean
) =>
  isSealed
    ? [...new Set(links.map(({ versionId }) => versionId))].map(
        (versionId) => ({ versionId, role: null })
      )
    : links.map(({ versionId, role }) => ({ versionId, role }))

const whole = (
  { experiment: one, readings, steps, withheld, withheldReadings }: Shown,
  lines: number,
  strategies: readonly ExperimentStrategy[]
) => {
  const { createdTs, updatedTs, registeredBy: _, repeats, ...told } = one
  return {
    ...told,
    registered: at(createdTs),
    by: registrar(one),
    /** How many lines of the old record are variants of it: `experiments_list` with `partOf` has them. */
    lines,
    changed: at(updatedTs),
    repeats: (repeats ?? []).map(({ ts, by, id, title }) => ({
      ...{ time: at(ts), by: givenBy(by) },
      ...{ id, title },
    })),
    /** The fields that the seal keeps from the reader, whether they hold something or not. */
    ...(withheld.length > 0 && { withheld }),
    /** The first one first. Left out when nobody took one, as for each experiment of the old record. */
    ...(readings.length > 0 && {
      readings: readings.map(readingTold),
      /** The `n` of the reading that the verdict rests on. */
      judgedBy: standingJudge(readings)?.n ?? null,
    }),
    /** The `n` of each reading whose numbers the seal keeps from the reader. */
    ...(withheldReadings.length > 0 && { withheldReadings }),
    ...(steps.length > 0 && { steps: steps.map(stepTold) }),
    ...(strategies.length > 0 && {
      strategies: versionsBeside(strategies, withheld.length > 0),
    }),
  }
}
export type WholeExperiment = ReturnType<typeof whole>

/** What the registry is read with. The Lab brings the same (`lib/lab/experiments/load.ts`). */
export interface RegistryContext {
  viewer: Viewer
  tools: Pick<Context["tools"], "openDb">
  caller: Caller
}

export interface ExperimentsPage {
  older: string | null
  /** Of the whole registry, whatever the filters. */
  subjects: SubjectCount[]
  experiments: ShortExperiment[]
}

/** The experiments that a search may not find by their verdict or their result: that it finds one would tell it. */
async function keptFrom(
  db: Db,
  { text, verdict }: ExperimentQuery,
  { viewer, caller }: RegistryContext
): Promise<string[] | NoExperimentRegistry> {
  if (text === undefined && verdict === undefined) return []
  const sources = await listExperimentSources(db, viewer)
  return sources === NO_EXPERIMENT_REGISTRY
    ? sources
    : sources
        .filter((one) => isSealedExperiment(one, caller))
        .map(({ id }) => id)
}

/** What `experiments_list` answers, and `/lab/experiments` shows. */
export async function experimentsPage(
  query: ExperimentQuery,
  context: RegistryContext
): Promise<Answer<ExperimentsPage>> {
  const db = await registryDb(context)
  if (!db.ok) return db
  const keptResults = await keptFrom(db.value, query, context)
  if (keptResults === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
  const [page, subjects] = await Promise.all([
    listExperiments(db.value, context.viewer, { ...query, keptResults }),
    countExperiments(db.value, context.viewer),
  ])
  if (page === NO_EXPERIMENT_REGISTRY || subjects === NO_EXPERIMENT_REGISTRY)
    return NO_REGISTRY
  // The experiments come last: a model is given the beginning of a long answer only (`forModel`).
  return yes({
    older: page.next,
    subjects,
    experiments: page.rows.map((experiment) =>
      short(partsShownTo(context.caller, { experiment }).experiment)
    ),
  })
}

/**
 * Why a change cannot name this experiment as the one it follows from: there is none. Null
 * when there is, and also when the registry does not answer: a bot can be stopped without it.
 */
export async function experimentProblem(
  id: string | null | undefined,
  { viewer, tools }: Pick<RegistryContext, "viewer" | "tools">
): Promise<Answer<never> | null> {
  if (id === null || id === undefined) return null
  try {
    const db = await tools.openDb()
    return db && (await readExperiment(db, viewer, id)) === null
      ? noExperiment(id)
      : null
  } catch (error) {
    logError("looking up the experiment of a change", error)
    return null
  }
}

/** What `experiment_read` answers, and the page of one experiment shows. */
export async function experimentWith(
  id: string,
  context: RegistryContext
): Promise<Answer<WholeExperiment>> {
  const db = await registryDb(context)
  if (!db.ok) return db
  const [found, lines, readings, steps, strategies] = await Promise.all([
    readExperiment(db.value, context.viewer, id),
    countExperimentLines(db.value, context.viewer, id),
    listReadings(db.value, context.viewer, id),
    listSteps(db.value, context.viewer, id),
    listExperimentStrategies(db.value, context.viewer, { experimentId: id }),
  ])
  if (found === NO_EXPERIMENT_REGISTRY || lines === NO_EXPERIMENT_REGISTRY)
    return NO_REGISTRY
  if (!found) return noExperiment(id)
  const shown = partsShownTo(context.caller, {
    experiment: found,
    // A database from before migration 0017 has neither.
    readings: readings === NO_EXPERIMENT_REGISTRY ? [] : readings,
    steps: steps === NO_EXPERIMENT_REGISTRY ? [] : steps,
  })
  return yes(
    whole(shown, lines, strategies === NO_STRATEGY_STORE ? [] : strategies)
  )
}

export const experimentReaders: Pick<
  Readers,
  "experiments_list" | "experiment_read"
> = {
  experiments_list: (
    { before, most, repeated, ...filters },
    { viewer, tools }
  ) =>
    experimentsPage(
      { ...filters, isRepeated: repeated, cursor: before, limit: most },
      { viewer, tools, caller: "agent" }
    ),

  experiment_read: ({ id }, { viewer, tools }) =>
    experimentWith(id, { viewer, tools, caller: "agent" }),
}
