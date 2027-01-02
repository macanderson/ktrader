/**
 * The plan of an experiment and the steps on the way to its answer: `experiment_plan_revise`
 * and `experiment_steps_set`. The plan is fixed with the first reading.
 */
import { type ExperimentStep, MOST_STEPS } from "@ktrader/core/experiments"
import {
  addSteps,
  type Db,
  finishStep,
  listReadings,
  listSteps,
  NO_EXPERIMENT_REGISTRY,
  readExperiment,
  reviseExperimentPlan,
  setSteps,
  type Viewer,
} from "@ktrader/db"

import type { Answer } from "../http"
import { clipped, NO_REGISTRY, noExperiment } from "./experiments-read"
import { type Changes, no, yes } from "./handler"
import { databaseChange } from "./rehearsal"
import { isSealedExperiment } from "./sealed-experiments"

const planFixed = (id: string): Answer<never> =>
  no(
    409,
    "plan_fixed",
    `"${id}" has a reading, so its plan is fixed and nothing was changed. Write the new plan down as an experiment of its own: experiment_register with a new id, its own variation or days, and "followsId":"${id}".`
  )

/**
 * The refusal to change a plan that is fixed, for one that is sealed for an agent. Asked
 * before the plans are compared: that a change is taken for none would say what the plan holds.
 */
async function refusalUnseen(
  db: Db,
  viewer: Viewer,
  id: string
): Promise<Answer<never> | null> {
  const experiment = await readExperiment(db, viewer, id)
  if (experiment === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
  if (experiment === null) return noExperiment(id)
  if (!isSealedExperiment(experiment, "agent")) return null
  const readings = await listReadings(db, viewer, id)
  if (readings === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
  return readings.length > 0 ? planFixed(id) : null
}

const stepWords = (id: string, steps: readonly ExperimentStep[]): string => {
  const done = steps.filter(({ doneTs }) => doneTs !== null).length
  const next = steps.find(({ doneTs }) => doneTs === null)
  return steps.length === 0
    ? `"${id}" has no steps.`
    : `"${id}" has ${steps.length.toString()} steps, ${done.toString()} of them done. ${next ? `Step ${next.n.toString()} is next.` : "All are done."}`
}

export const planChanges: Pick<
  Changes,
  "experiment_plan_revise" | "experiment_steps_set"
> = {
  experiment_plan_revise: databaseChange<"experiment_plan_revise">({
    summary: "Change the plan of an experiment that has no reading yet.",
    next: ({ id }) =>
      `experiment_run_start {"id":"${id}","program":"notes/..."} runs its study.`,
    async work(db, { id, ...changes }, { viewer, tools }) {
      const refusal = await refusalUnseen(db, viewer, id)
      if (refusal) return refusal
      const answer = await reviseExperimentPlan(
        db,
        viewer,
        id,
        changes,
        tools.now()
      )
      if (answer === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
      if (answer.revised)
        return yes(
          `The plan of "${id}" says what you sent. Sending the same again changes nothing.`
        )
      switch (answer.problem) {
        case "no_experiment":
          return noExperiment(id)
        case "has_reading":
          return planFixed(id)
        case "follows_nothing":
          return no(
            404,
            "follows_nothing",
            answer.followsId === id
              ? `followsId: an experiment cannot continue itself. Send the id of an earlier one, or null.`
              : `followsId: there is no experiment called "${answer.followsId}". experiments_list has every id. Send one of them, or null.`
          )
      }
    },
  }),

  experiment_steps_set: databaseChange<"experiment_steps_set">({
    summary: "Write down the steps of an experiment.",
    next: ({ id }, done) => {
      const step = /Step (\d+) is next/.exec(done)?.[1]
      return step === undefined
        ? `experiment_read {"id":"${id}"} shows how it stands.`
        : `experiment_steps_set {"id":"${id}","done":[${step}]} marks that one as done.`
    },
    async work(db, { id, add, steps, done = [] }, { viewer, tools }) {
      const found = await readExperiment(db, viewer, id)
      if (found === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
      if (found === null) return noExperiment(id)
      if (steps !== undefined) {
        // Whatever the new list says: one that is taken would tell that it has the texts of the steps that are done.
        if (isSealedExperiment(found, "agent")) {
          const old = await listSteps(db, viewer, id)
          if (old === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
          if (old.some(({ doneTs }) => doneTs !== null))
            return dropsDoneUnseen(id)
        }
        const answer = await setSteps(db, viewer, id, steps)
        if (answer === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
        if (!answer.set)
          return answer.problem === "no_experiment"
            ? noExperiment(id)
            : isSealedExperiment(found, "agent")
              ? dropsDoneUnseen(id)
              : dropsDone(id, answer.steps)
      }
      if (add !== undefined) {
        const answer = await addSteps(db, viewer, id, add)
        if (answer === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
        if (!answer.added)
          return answer.problem === "no_experiment"
            ? noExperiment(id)
            : tooManySteps(id, answer.count)
      }
      for (const n of done) {
        const answer = await finishStep(db, viewer, id, n, tools.now())
        if (answer === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
        if (!answer.finished) return noStep(id, n)
      }
      const now = await listSteps(db, viewer, id)
      return now === NO_EXPERIMENT_REGISTRY
        ? NO_REGISTRY
        : yes(stepWords(id, now))
    },
  }),
}

const tooManySteps = (id: string, count: number): Answer<never> =>
  no(
    409,
    "too_many_steps",
    `add: "${id}" has ${count.toString()} steps and takes ${MOST_STEPS.toString()}, so none was added. Put several into one step.`
  )

const noStep = (id: string, n: number): Answer<never> =>
  no(
    404,
    "no_step",
    `done: "${id}" has no step ${n.toString()}, so nothing was changed. experiment_read {"id":"${id}"} shows its steps with their numbers.`
  )

/** The text of a step is kept from an agent when its experiment is sealed, and so is whether a list has it. */
const dropsDoneUnseen = (id: string): Answer<never> =>
  no(
    409,
    "drops_done",
    `steps: "${id}" has a step that is done, and its text is kept from agents. So an agent cannot write the list again. Put new steps behind it with add, and mark steps with done: experiment_steps_set {"id":"${id}","add":[{"text":"..."}]}.`
  )

const dropsDone = (
  id: string,
  steps: readonly ExperimentStep[]
): Answer<never> =>
  no(
    409,
    "drops_done",
    `steps: a step that is done stays in the list of "${id}" with the same text. Add these to yours: ${steps.map(({ text }) => JSON.stringify(clipped(text))).join(", ")}. Or send only the new ones in add.`
  )
