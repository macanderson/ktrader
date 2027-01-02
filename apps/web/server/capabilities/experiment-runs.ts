/**
 * The two ways to set an experiment going (decision D4 of the Lab: study runs and coding
 * sessions). `experiment_run_start` runs a study that is written, and `coding_start` with
 * `experiment` lets a session write one: `coding.ts` takes `studyTask` and `beginWith` from here.
 */
import type { Approval } from "@ktrader/capabilities/approval"
import type { InputOf } from "@ktrader/capabilities/registry"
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
import { changesBetween, readApprovals } from "./store"
import {
  type Studies,
  STUDY_PAGE,
  STUDY_REPOSITORY,
  TOKEN_NEEDS,
} from "./study-runs"

const AGAIN =
  "The same call came a few minutes ago, so nothing new was started."

/** The same call within this time was sent twice by mistake, as after an answer that got lost. */
const SAME_CALL_MS = 10 * 60_000
/** An entry begins right after it was written down. One that still waits after this was given up, and did nothing. */
const BEGINS_WITHIN_MS = 60_000

/**
 * The changes that stand before this one in the log, oldest first. By their place there and
 * not by their time: of two calls at the same moment each then finds the same one first.
 */
async function changesBefore({
  viewer,
  tools,
  change,
}: ChangeContext): Promise<Approval[]> {
  const now = tools.now()
  const from = now - SAME_CALL_MS
  const recent = await changesBetween(tools.store, viewer, from, now)
  // After the record: what is not on the list any more was filed, and so was over before this one.
  const list = await readApprovals(tools.store, viewer)
  const own = list.findIndex(({ id }) => id === change)
  const listed = new Set(list.map(({ id }) => id))
  return [
    ...recent.filter(({ id }) => !listed.has(id)),
    ...list
      .slice(0, own < 0 ? list.length : own)
      .filter(({ askedTs }) => askedTs >= from),
  ]
}

/**
 * What to answer when the same call came a moment ago, or is being carried out right now.
 * Null when there was none. Both calls start something, so a second one would do it twice.
 * @param another How to start it once more on purpose, when another call can.
 */
export async function saidBefore(
  capability: "experiment_run_start" | "coding_start",
  input: object,
  context: ChangeContext,
  another: string | null
): Promise<string | null> {
  const now = context.tools.now()
  const isAtWork = ({ state, askedTs }: Approval): boolean =>
    state === "done" ||
    state === "running" ||
    (state === "waiting" && now - askedTs < BEGINS_WITHIN_MS)
  const same = (await changesBefore(context)).find(
    (one) =>
      one.capability === capability &&
      isAtWork(one) &&
      !one.outcome?.startsWith(AGAIN) &&
      JSON.stringify(one.input) === JSON.stringify(input)
  )
  if (!same) return null
  const over = new Date(same.askedTs + SAME_CALL_MS).toISOString()
  return [
    AGAIN,
    same.outcome ??
      "It is still being carried out, and approvals_list shows what comes of it.",
    another ?? `To do it once more on purpose, send it again after ${over}.`,
  ].join(" ")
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
    `LAB_GITHUB_TOKEN is not set at the backend, so it cannot start a study. The owner sets it: a GitHub token with ${TOKEN_NEEDS}. Until then start it yourself: gh workflow run study.yml -R ${STUDY_REPOSITORY} --ref main -f program=${program}`
  )

/** The call that writes down the number that decides, of a run of the lab. What was measured is still to be added. */
const readingOf = (run: {
  id: string
  metric?: string | undefined
  unit?: string | undefined
  program: string
  commit: string
  runUrl: string
}): string =>
  `experiment_reading_add ${JSON.stringify({ kind: "judge", ...run, provenance: "lab" })}`

const COMMIT = /\b[0-9a-f]{40}\b/
const RUN = /https:\/\/github\.com\/\S+\/actions\/runs\/\d+/

/** What starts the study and the commit that it runs from, or why it cannot start. */
async function startable(
  input: InputOf<"experiment_run_start">,
  context: Context
): Promise<Answer<{ studies: Studies; commit: string }>> {
  const found = await registered(input.id, context)
  if (!found.ok) return found
  const { studies } = context.tools
  if (studies === null) return NO_TOKEN(input.program)
  const { db } = found.value
  const commit = await studies.commitFor(input, input.id, async (id) => {
    const one = await readExperiment(db, context.viewer, id)
    return one === null || one === NO_EXPERIMENT_REGISTRY
      ? null
      : one.hypothesis
  })
  return commit.ok ? yes({ studies, commit: commit.value }) : commit
}

export const runChanges: Pick<Changes, "experiment_run_start"> = {
  experiment_run_start: {
    // `done` names the commit and the run, also of a call that came twice.
    next: ({ id, program }, done) =>
      `When the run is over, send each number that came out, with its metric, unit and value added: ${readingOf(
        {
          ...{ id, program },
          commit: COMMIT.exec(done)?.[0] ?? "the commit of the run",
          runUrl: RUN.exec(done)?.[0] ?? "the address of the run",
        }
      )}`,
    async prepare(input, context) {
      const can = await startable(input, context)
      return can.ok
        ? plan("Run the study of an experiment.", ...sentFields(input))
        : can
    },
    async run(input, context) {
      // Worked out again: main can have moved since `prepare`, and this is the commit that runs.
      const can = await startable(input, context)
      if (!can.ok) return can
      const { studies, commit } = can.value
      const before = await saidBefore(
        "experiment_run_start",
        input,
        context,
        input.commit === undefined
          ? `To run it once more on purpose, send it with "commit":"${commit}".`
          : null
      )
      if (before !== null) return yes(before)
      const { id, ...asked } = input
      const answer = await studies.start({ ...asked, commit })
      if (!answer.ok) return answer
      const url = answer.value
      const missed = await beginWith(id, url, context)
      return yes(
        `Started the study at commit ${commit}${url === null ? `. GitHub did not name its run: it is the newest one on ${STUDY_PAGE}, and it writes its address to the experiment.` : `: ${url}`}${missed}`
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
  // Of a plan that is kept from agents it has the metric and the unit, and no bar.
  const { decides } = one
  const reading = readingOf({
    id,
    ...(decides && { metric: decides.metric, unit: decides.unit }),
    program: "notes/its-folder/its-program.py",
    commit: "the commit of the run",
    runUrl: "the address of the run",
  })
  return yes(
    [
      `Answer the experiment "${id}" of ktrader's registry. It is registered already. This is what was written down before any number was seen:`,
      JSON.stringify(told, null, 2),
      ...(more === undefined ? [] : [more]),
      `How:
1. In ${STUDY_REPOSITORY}, write the study program in a folder of its own under notes/, with a PLAN.md beside it. The plan has the line "Experiment: \`${id}\`" and a section "Hypothesis" with the hypothesis above, word for word.
2. Start it from its pushed commit: experiment_run_start ${JSON.stringify({ id, program: "notes/its-folder/its-program.py", commit: "git rev-parse HEAD" })}, or gh workflow run study.yml -R ${STUDY_REPOSITORY} --ref main with program and commit.
3. Write down every number that came out. The one that decides is the judge: ${reading}, with its value${decides ? "" : ", its metric and its unit"} added. A number that no run of the workflow measured has provenance seen. Then end the experiment with experiment_record_result.
The commands are those of ktrader: node apps/cli/bin/ktrader.mjs help, in macanderson/ktrader. Where you cannot reach them, put the numbers into the notes of the study and say so at the end.
No result goes into macanderson/ktrader, which is public. A failure is a result too: do not change the plan to get another one.`,
    ].join("\n\n")
  )
}
