/**
 * `experiment_reading_add`: one measured number for an experiment.
 *
 * WHAT AN AGENT LEARNS FROM IT (`sealed-experiments.ts`): of a reading on days that are kept
 * from agents, whether it was added, and nothing else. `addReading` tells more: that a
 * guessed value is the stored one (`repeated`, `differs`), a stored reading (`judged_already`)
 * and a verdict (`contradicts_verdict`). All four get the one answer of `NOT_ADDED`, and so does a
 * judge reading of another number than the plan names, whose `decides` is kept too. And a judge
 * reading for an experiment that is done is refused before it is looked at: that one is added
 * and the opposite one is not would tell the verdict too.
 */
import {
  type Experiment,
  type ExperimentReading,
  reachesBar,
} from "@ktrader/core/experiments"
import type { InputOf } from "@ktrader/capabilities/registry"
import {
  addReading,
  type Db,
  listReadings,
  NO_EXPERIMENT_REGISTRY,
  readExperiment,
  type ReadingWish,
  type Viewer,
} from "@ktrader/db"

import type { Answer } from "../http"
import { NO_REGISTRY, noExperiment } from "./experiments-read"
import { agentOf, type Changes, no, yes } from "./handler"
import { databaseChange } from "./rehearsal"
import { isSealedReading } from "./sealed-experiments"

type Sent = InputOf<"experiment_reading_add">

/** The bar of the plan when this reading measured the number that decides. */
const barFor = ({ decides }: Experiment, { metric, unit }: Sent) =>
  decides !== null && decides.metric === metric && decides.unit === unit
    ? decides
    : null

/** Whether the plan says that the value passes. Null when it does not say. */
function passedBy(experiment: Experiment, sent: Sent): boolean | null {
  const bar = barFor(experiment, sent)
  return bar === null || sent.value === null
    ? null
    : reachesBar(bar, sent.value)
}

function wishOf(experiment: Experiment, sent: Sent, by: string): ReadingWish {
  const days = sent.kind === "live" ? { from: null, to: null } : experiment.data
  return {
    experimentId: experiment.id,
    kind: sent.kind,
    metric: sent.metric,
    unit: sent.unit,
    value: sent.value,
    margin: sent.margin ?? null,
    baselineValue: sent.baselineValue ?? null,
    sampleCount: sent.sampleCount ?? null,
    sampleDays: sent.sampleDays ?? null,
    versionsTried: sent.versionsTried ?? null,
    luckShare: sent.luckShare ?? null,
    passed:
      sent.passed === undefined ? passedBy(experiment, sent) : sent.passed,
    dataFrom: sent.dataFrom === undefined ? days.from : sent.dataFrom,
    dataTo: sent.dataTo === undefined ? days.to : sent.dataTo,
    provenance: sent.provenance,
    program: sent.program ?? null,
    commit: sent.commit ?? null,
    runUrl: sent.runUrl,
    outputSha256: sent.outputSha256 ?? null,
    note: sent.note ?? null,
    by,
    corrects: sent.corrects ?? null,
  }
}

const NOT_ADDED = (id: string): Answer<never> =>
  no(
    409,
    "reading_not_added",
    `No reading was added to "${id}". It has one of this runUrl, metric, kind and days already, or a judge reading, or it is a judge reading whose metric and unit are not those in decides of the plan. Which of these it is is kept from agents. If you sent this one before, it is there and nothing is left to do. If it is a judge reading, send the metric and the unit as the plan names them. To replace a wrong one, send its n in corrects: experiment_read {"id":"${id}"} shows them.`
  )

const doneUnseen = (id: string): Answer<never> =>
  no(
    409,
    "done_already",
    `"${id}" is done, and its days are kept from agents, so it takes no judge reading. Nothing was added. If it has no judge reading yet, set it back with experiment_record_result {"id":"${id}","status":"running"} and send this again.`
  )

const newDays = (id: string): string =>
  `experiment_register with a new id, the new days in data and "followsId":"${id}"`

/** What two readings of one measurement can differ in, as `addReading` compares them. */
const MEASURED = [
  ...(["unit", "value", "margin", "baselineValue", "sampleCount"] as const),
  ...(["sampleDays", "versionsTried", "luckShare", "passed"] as const),
  "outputSha256",
] as const
const differences = (old: ExperimentReading, wish: ReadingWish): string =>
  MEASURED.filter((field) => old[field] !== wish[field])
    .map((field) => `${field} is ${String(old[field])} there`)
    .join(", ")

/** The readings that one of this kind can correct. */
async function correctable(
  db: Db,
  viewer: Viewer,
  { experimentId, kind }: ReadingWish
): Promise<string> {
  const readings = await listReadings(db, viewer, experimentId)
  const open =
    readings === NO_EXPERIMENT_REGISTRY
      ? []
      : readings.filter(
          (one) =>
            one.kind === kind &&
            !readings.some(({ corrects }) => corrects === one.n)
        )
  return open.length === 0
    ? `"${experimentId}" has no ${kind} reading to correct. Leave corrects out.`
    : `Of this kind these can be corrected: ${open.map(({ n }) => n.toString()).join(", ")}.`
}

const added = (
  { id, decides }: Experiment,
  { n, kind, passed }: ExperimentReading,
  isSealed: boolean
): string => {
  const what = `Added reading ${n.toString()} to "${id}".`
  if (kind !== "judge") return what
  if (isSealed)
    return `${what} Its days are kept from agents, so an agent cannot write down how it ends. The owner can.`
  return passed === null
    ? `${what} It does not say whether it passed${decides === null ? ", because the plan names no number that decides" : ""}, so send a verdict when you end the experiment.`
    : `${what} It ${passed ? "passed" : "did not pass"}. experiment_record_result {"id":"${id}","status":"done"} ends the experiment with that.`
}

export const readingChanges: Pick<Changes, "experiment_reading_add"> = {
  experiment_reading_add: databaseChange<"experiment_reading_add">({
    summary: "Add a reading to an experiment.",
    next: ({ id, kind }) =>
      kind === "learn"
        ? `experiment_reading_add {"id":"${id}","kind":"judge"} adds the number that decides, when it is not there yet.`
        : `experiment_read {"id":"${id}"} shows it with its other readings.`,
    async work(db, sent, context) {
      const { viewer, tools } = context
      const { id } = sent
      const experiment = await readExperiment(db, viewer, id)
      if (experiment === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
      if (experiment === null) return noExperiment(id)
      const wish = wishOf(experiment, sent, agentOf(context).agentId)
      const isSealed = isSealedReading(experiment, wish, "agent")
      if (isSealed && wish.kind === "judge" && experiment.status === "done")
        return doneUnseen(id)
      const { decides } = experiment
      if (
        wish.kind === "judge" &&
        decides !== null &&
        !barFor(experiment, sent)
      )
        return isSealed
          ? NOT_ADDED(id)
          : no(
              409,
              "other_metric",
              `${decides.metric === sent.metric ? "unit" : "metric"}: the plan of "${id}" is decided by "${decides.metric}" in "${decides.unit}", and this judge reading measures "${sent.metric}" in "${sent.unit}". Send the number that decides with "metric":${JSON.stringify(decides.metric)},"unit":${JSON.stringify(decides.unit)}, or send this one with "kind":"learn".`
            )
      const planned = passedBy(experiment, sent)
      // Not said of a sealed one: with a few tries it would tell the bar.
      if (!isSealed && planned !== null && wish.passed !== planned)
        return no(
          400,
          "passed_wrong",
          `passed: ${String(sent.value)} ${planned ? "reaches" : "does not reach"} the bar in the plan of "${id}". Leave passed out, and it is worked out for you.`
        )
      const answer = await addReading(db, viewer, wish, tools.now())
      if (answer === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
      if (answer.added) return yes(added(experiment, answer.reading, isSealed))
      switch (answer.problem) {
        case "no_experiment":
          return noExperiment(id)
        case "repeated":
          return isSealed
            ? NOT_ADDED(id)
            : yes(
                `Reading ${answer.reading.n.toString()} of "${id}" says this already, so nothing was added.`
              )
        case "differs":
          return isSealed
            ? NOT_ADDED(id)
            : no(
                409,
                "differs",
                `Reading ${answer.reading.n.toString()} of "${id}" has the same runUrl, metric, kind and days with other numbers: ${differences(answer.reading, wish)}. If it is wrong, send yours again with "corrects":${answer.reading.n.toString()}. If yours measures something else, give it a metric of its own.`
              )
        case "judged_already":
          return isSealed
            ? NOT_ADDED(id)
            : no(
                409,
                "judged_already",
                `"${id}" has its judge reading already: number ${answer.reading.n.toString()}. If that one is wrong, send yours with "corrects":${answer.reading.n.toString()}. To measure the same once more, send "kind":"repeat". To test new days, ${newDays(id)}.`
              )
        case "contradicts_verdict":
          return isSealed
            ? NOT_ADDED(id)
            : no(
                409,
                "contradicts_verdict",
                `"${id}" is done with the verdict "${String(answer.verdict)}", and this reading says the opposite. Set it back with experiment_record_result {"id":"${id}","status":"running"}, and send this again.`
              )
        case "corrects_nothing":
          return no(
            409,
            "corrects_nothing",
            `corrects: there is no ${wish.kind} reading ${String(wish.corrects)} that is not corrected yet. ${await correctable(db, viewer, wish)}`
          )
        case "outside_data":
          return no(
            409,
            "outside_data",
            `dataTo: the data of "${id}" ends on ${String(experiment.data.to)}, and a judge reading ends by then. Send such a dataTo, or test the new days as an experiment of their own: ${newDays(id)}.`
          )
        case "days_reversed":
          return no(
            400,
            "days_reversed",
            `dataTo: ${String(wish.dataTo)} is before ${String(wish.dataFrom)}. Send both dataFrom and dataTo.`
          )
        case "bad_luck_share":
          return no(
            400,
            "bad_luck_share",
            "luckShare: send a share from 0 to 1, such as 0.04 for 4 in 100."
          )
        case "in_future":
          return no(409, "in_future", "Send the reading again.")
      }
    },
  }),
}
