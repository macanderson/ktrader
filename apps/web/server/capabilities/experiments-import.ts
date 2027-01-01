/**
 * `experiment_import`: the record of the studies from before the experiment registry, brought
 * into it (`docs/agent.md`, "The old record"). `packages/db/src/experiments-import.ts` says what
 * is added, marked and passed over. The program that reads the files is in the private data
 * repository, beside them.
 */
import type { InputOf } from "@ktrader/capabilities/registry"
import {
  importExperiments,
  type ImportPlan,
  type ImportProblem,
  NO_EXPERIMENT_REGISTRY,
  type OldRecord,
  planImport,
} from "@ktrader/db"

import type { Answer } from "../http"
import { detail, plan } from "./change-words"
import { NO_REGISTRY, registryDb } from "./experiments-read"
import { type Changes, no } from "./handler"

const PROBLEMS: Record<ImportProblem["kind"], string> = {
  twice: "Sent more than once, or with the same subject, variation and data",
  id_taken: "Another experiment has the id already",
  tested_already:
    "The registry has an experiment with the same subject, variation and data. Send its id in marks",
  no_experiment: "There is no such experiment",
  registered:
    "These were registered, or come from another line of the old record",
}

const refusal = ({ kind, ids }: ImportProblem): Answer<never> =>
  no(
    409,
    kind,
    `${PROBLEMS[kind]}: ${ids.slice(0, 20).join(", ")}${ids.length > 20 ? ` and ${(ids.length - 20).toString()} more` : ""}. Nothing was brought in.`
  )

const countWords = ({ added, marked, known }: ImportPlan): string =>
  `${added.length.toString()} added, ${marked.length.toString()} marked, ${known.toString()} there already`

const recordOf = (input: InputOf<"experiment_import">): OldRecord => input

export const experimentImport: Pick<Changes, "experiment_import"> = {
  experiment_import: {
    async prepare(input, context) {
      const db = await registryDb(context)
      if (!db.ok) return db
      const answer = await planImport(db.value, context.viewer, recordOf(input))
      if (answer === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
      if (!answer.ok) return refusal(answer.problem)
      const files = [...input.experiments, ...input.marks].map(
        ({ imported }) => imported.file
      )
      return plan(
        "Bring experiments of the old record into the registry.",
        detail("Experiments", countWords(answer.plan)),
        detail("From", [...new Set(files)].join(", "))
      )
    },
    async run(input, context) {
      const db = await registryDb(context)
      if (!db.ok) return db
      const answer = await importExperiments(
        db.value,
        context.viewer,
        recordOf(input),
        context.tools.now()
      )
      if (answer === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
      return answer.ok
        ? {
            ok: true,
            value: `Brought in the old record: ${countWords(answer.plan)}.`,
          }
        : refusal(answer.problem)
    },
  },
}
