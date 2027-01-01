/**
 * The two ways to set an experiment going (decision D4 of the Lab: study runs and coding
 * sessions). `experiment_run_start` runs a study that is written, and `coding_start` with
 * `experiment` lets a session write one: `coding.ts` takes `studyTask` and `beginWith` from here.
 */
import {
  type Experiment,
  EXPERIMENT_PLAN_FIELDS,
} from "@ktrader/core/experiments"
import {
  type Db,
  NO_EXPERIMENT_REGISTRY,
  readExperiment,
  recordExperimentResult,
} from "@ktrader/db"

import type { Answer } from "../http"
import { logError } from "../log"
import { plan } from "./change-words"
import {
  experimentWith,
  NO_REGISTRY,
  noExperiment,
  registryDb,
} from "./experiments-read"
import {
  type ChangeContext,
  type Changes,
  type Context,
  no,
  yes,
} from "./handler"
import { sentFields } from "./rehearsal"
import { readApprovals } from "./store"
import { STUDY_PAGE, STUDY_REPOSITORY } from "./study-runs"

const AGAIN =
  "The same call came a few minutes ago, so nothing new was started."

/** The same call within this time was sent twice by mistake, as after an answer that got lost. */
const SAME_CALL_MS = 10 * 60_000

/** What came of the same call a moment ago, with a word about it. Null when there was none. It starts something, so a second one would do it twice. */
export async function saidBefore(
  capability: "experiment_run_start" | "coding_start",
  input: object,
  { viewer, tools, change }: ChangeContext
): Promise<string | null> {
  const entries = await readApprovals(tools.store, viewer)
  const same = entries.findLast(
    (one) =>
      one.capability === capability &&
      one.id !== change &&
      one.state === "done" &&
      tools.now() - one.askedTs < SAME_CALL_MS &&
      JSON.stringify(one.input) === JSON.stringify(input)
  )
  const said = same?.outcome ?? null
  return said === null || said.startsWith(AGAIN) ? said : `${AGAIN} ${said}`
}

const registered = async (
  id: string,
  { viewer, tools }: Context
): Promise<Answer<{ db: Db; experiment: Experiment }>> => {
  const db = await registryDb({ tools })
  if (!db.ok) return db
  const experiment = await readExperiment(db.value, viewer, id)
  if (experiment === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
  return experiment === null
    ? noExperiment(id)
    : yes({ db: db.value, experiment })
}

/**
 * Sets a planned experiment to running and adds the address of what works on it. Answers with
 * what to tell when that failed: the work goes on all the same.
 */
export async function beginWith(
  id: string,
  run: string | null,
  context: Context
): Promise<string> {
  try {
    const found = await registered(id, context)
    if (!found.ok) throw new Error(found.refusal.error)
    const { db, experiment } = found.value
    const { status } = experiment
    const answer = await recordExperimentResult(
      db,
      context.viewer,
      id,
      {
        status: status === "planned" ? "running" : status,
        ...(run !== null && { links: { runs: [run] } }),
      },
      context.tools.now()
    )
    if (answer === NO_EXPERIMENT_REGISTRY || !answer.recorded)
      throw new Error(`The experiment ${id} was not changed.`)
    return ""
  } catch (error) {
    logError("writing down that an experiment is running", error)
    return ` It is not written down with the experiment yet: send experiment_record_result ${JSON.stringify({ id, status: "running", ...(run !== null && { links: { runs: [run] } }) })}.`
  }
}

const NO_TOKEN = (program: string): Answer<never> =>
  no(
    503,
    "no_lab_token",
    `LAB_GITHUB_TOKEN is not set at the backend, so it cannot start a study. The owner sets it: a GitHub token with "Actions: read and write" on ${STUDY_REPOSITORY}. Until then start it yourself: gh workflow run study.yml -R ${STUDY_REPOSITORY} --ref main -f program=${program}`
  )

export const runChanges: Pick<Changes, "experiment_run_start"> = {
  experiment_run_start: {
    next: ({ id }) =>
      `When the run is over, experiment_reading_add {"id":"${id}"} with its numbers and its address in runUrl.`,
    async prepare(input, context) {
      const found = await registered(input.id, context)
      if (!found.ok) return found
      if (context.tools.startStudy === null) return NO_TOKEN(input.program)
      return plan("Run the study of an experiment.", ...sentFields(input))
    },
    async run(input, context) {
      const { startStudy } = context.tools
      if (startStudy === null) return NO_TOKEN(input.program)
      const before = await saidBefore("experiment_run_start", input, context)
      if (before !== null) return yes(before)
      const { id, ...asked } = input
      const answer = await startStudy(asked)
      if (!answer.started)
        return no(answer.status, "study_not_started", answer.problem)
      const missed = await beginWith(id, answer.url, context)
      return yes(
        `${answer.url === null ? `Started the study. GitHub did not name its run: it is the newest one on ${STUDY_PAGE}, and it writes its address to the experiment.` : `Started the study: ${answer.url}`}${missed}`
      )
    },
  },
}
/** What a coding session is told about an experiment. What is kept from agents is not in it. */
export async function studyTask(
  id: string,
  more: string | undefined,
  { viewer, tools }: Context
): Promise<Answer<string>> {
  const found = await experimentWith(id, { viewer, tools, caller: "agent" })
  if (!found.ok) return found
  const one = found.value
  const withheld = new Set(one.withheld ?? [])
  const plans = EXPERIMENT_PLAN_FIELDS.filter(
    (field) => one[field] !== null && !withheld.has(field)
  ).map((field) => [field, one[field]])
  const { title, question, hypothesis, subject, variation, data } = one
  const told = {
    ...{ id, title, question, hypothesis, subject, variation, data },
    ...(Object.fromEntries(plans) as object),
    steps: (one.steps ?? []).filter(({ done }) => done === null),
  }
  return yes(
    [
      `Answer the experiment "${id}" of ktrader's registry. It is registered already. This is what was written down before any number was seen:`,
      JSON.stringify(told, null, 2),
      ...(more === undefined ? [] : [more]),
      `How:
1. In ${STUDY_REPOSITORY}, write the study program in a folder of its own under notes/, with a PLAN.md beside it. The plan has the line "Experiment: \`${id}\`" and a section "Hypothesis" with the hypothesis above, word for word.
2. Start it from its pushed commit: experiment_run_start, or gh workflow run study.yml -R ${STUDY_REPOSITORY} --ref main with program and commit.
3. Write down every number that came out with experiment_reading_add: the one that decides as kind judge, with the address of the run as runUrl. Then end the experiment with experiment_record_result.
The commands are those of ktrader: node apps/cli/bin/ktrader.mjs help, in macanderson/ktrader. Where you cannot reach them, put the numbers into the notes of the study and say so at the end.
No result goes into macanderson/ktrader, which is public. A failure is a result too: do not change the plan to get another one.`,
    ].join("\n\n")
  )
}
