/**
 * The experiment registry as `experiments_list` and `experiment_read` answer it, and the
 * words that every experiment capability shares (`docs/agent.md`, "The experiment
 * registry"). It only reads. `experiments.ts` registers an experiment and writes down how
 * one stands, and `@ktrader/db/experiments` keeps the rows.
 */
import type {
  Experiment,
  ExperimentLinks,
  ExperimentVariation,
} from "@ktrader/core/experiments"
import type { Db } from "@ktrader/db"
import {
  listExperiments,
  NO_EXPERIMENT_REGISTRY,
  readExperiment,
} from "@ktrader/db"

import type { Answer } from "../http"
import { type Context, no, type Readers, yes } from "./handler"
import { at } from "./plain"

/** What every experiment capability answers until migration 0015 is in the database. */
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
}: Pick<Context, "tools">): Promise<Answer<Db>> {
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

/** An experiment as the list shows it: enough to tell whether it is worth reading. */
const short = (one: Experiment) => ({
  id: one.id,
  title: one.title,
  subject: one.subject,
  variation: one.variation,
  data: one.data,
  status: one.status,
  verdict: one.verdict,
  result: firstLine(one.result),
})

const whole = ({ createdTs, updatedTs, ...told }: Experiment) => ({
  ...told,
  registered: at(createdTs),
  changed: at(updatedTs),
})

export const experimentReaders: Pick<
  Readers,
  "experiments_list" | "experiment_read"
> = {
  async experiments_list({ before, most, ...filters }, context) {
    const db = await registryDb(context)
    if (!db.ok) return db
    const page = await listExperiments(db.value, context.viewer, {
      ...filters,
      cursor: before,
      limit: most,
    })
    if (page === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
    // The experiments come last: a model is given the beginning of a long answer only (`forModel`).
    return yes({ older: page.next, experiments: page.rows.map(short) })
  },

  async experiment_read({ id }, context) {
    const db = await registryDb(context)
    if (!db.ok) return db
    const found = await readExperiment(db.value, context.viewer, id)
    if (found === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
    return found ? yes(whole(found)) : noExperiment(id)
  },
}
