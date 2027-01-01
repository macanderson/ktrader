/**
 * How an experiment gets into the registry and how its result is written down:
 * `experiment_register` and `experiment_record_result` (`docs/agent.md`, "The experiment
 * registry"). Both happen at once. `experiments-read.ts` reads the registry.
 *
 * `experiment_register` is what keeps an experiment from being run twice. It refuses, and
 * changes nothing, in the three cases of `ExperimentClash`, and each refusal names the
 * experiments to read first.
 *
 * `experiment_import` is in `experiments-import.ts`.
 *
 * Nothing here runs a study, and nothing here reaches a bot, a strategy or a candidate.
 */
import type { WayIn } from "@ktrader/capabilities/approval"
import type { InputOf } from "@ktrader/capabilities/registry"
import {
  contradictsReading,
  type Experiment,
  EXPERIMENT_PLAN_FIELDS,
  experimentAfter,
  experimentFingerprint,
  type ExperimentPart,
  type ExperimentReading,
  type ExperimentStanding,
  standingJudge,
} from "@ktrader/core/experiments"
import {
  type Db,
  type ExperimentClash,
  type ExperimentWish,
  findExperimentClash,
  listExperiments,
  listReadings,
  NO_EXPERIMENT_REGISTRY,
  noteExperimentRepeat,
  readExperiment,
  recordExperimentResult,
  registerExperiment,
  type Viewer,
} from "@ktrader/db"

import type { Answer } from "../http"
import { logError } from "../log"
import { detail, plan } from "./change-words"
import { endedBy, nearestFirst } from "./experiment-judged"
import {
  clipped,
  firstLine,
  linkWords,
  NO_REGISTRY,
  noExperiment,
  registryDb,
  variationWords,
} from "./experiments-read"
import { type ChangeContext, type Changes, no, yes } from "./handler"
import { allOrNothing, rehearsed, sentFields } from "./rehearsal"
import { isSealedExperiment } from "./sealed-experiments"
import { linkVersions } from "./strategy-records"

const wishOf = (
  { links, seen, ...told }: InputOf<"experiment_register">,
  via: WayIn
): ExperimentWish => ({
  ...told,
  // Whoever continues an experiment has read it.
  seen: told.followsId ? [...seen, told.followsId] : seen,
  links: links ?? {},
  registeredBy: via,
})

/** Whoever asks for a capability is an agent to the seal, as in `experiments-read.ts`. */
const isSealed = (one: Experiment): boolean => isSealedExperiment(one, "agent")

const standingWords = (one: Experiment): string =>
  isSealed(one)
    ? `It is ${one.status}, and an agent is not told its verdict.`
    : one.verdict === null
      ? `It is ${one.status} and has no verdict yet.`
      : `It is ${one.status}, with the verdict "${one.verdict}".`

/** Its verdict for a list of several. */
const verdictWords = (one: Experiment): string =>
  isSealed(one)
    ? "its verdict is not shown to an agent"
    : (one.verdict ?? "no verdict yet")

/** A refusal is kept in the log of changes, which holds 4,000 letters of it (`approval.ts`). */
const MOST_NAMED_LETTERS = 3_000

/** Every experiment that is not in `seen`, or as many as a refusal holds, each with what sets it apart. */
function unseenWords(experiments: readonly Experiment[]): string {
  const named: string[] = []
  let letters = 0
  for (const one of experiments) {
    const { id, title, variation } = one
    const name = `"${id}" (${clipped(title, 80)}; ${clipped(variationWords(variation))}; ${verdictWords(one)})`
    letters += name.length
    if (letters > MOST_NAMED_LETTERS) break
    named.push(name)
  }
  const more = experiments.length - named.length
  return more > 0
    ? `${named.join(", ")}, and ${more.toString()} more that experiments_list shows for this subject`
    : named.join(", ")
}

function clashRefusal(
  clash: ExperimentClash,
  wish: ExperimentWish
): Answer<never> {
  if (clash.kind === "tested_already") {
    const { id, title } = clash.experiment
    return no(
      409,
      "tested_already",
      `This was tested already: the experiment "${id}" (${clipped(title)}) has the same subject, variation and data. ${standingWords(clash.experiment)} Read it with experiment_read instead of testing it again.`
    )
  }
  if (clash.kind === "id_taken")
    return no(
      409,
      "id_taken",
      `There is an experiment called "${clash.experiment.id}" already: ${clipped(clash.experiment.title)}. Choose another id.`
    )
  if (clash.kind === "follows_nothing")
    return no(
      404,
      "no_experiment",
      `followsId: there is no experiment called "${clash.followsId}" that this one could continue. experiments_list has every id. Send one of them, or leave followsId out.`
    )
  return no(
    409,
    "unseen_experiments",
    `Other experiments have tested "${wish.subject}", and seen does not name all of them. Missing: ${unseenWords(nearestFirst(clash.experiments, wish))}. Read each with experiment_read. If this one differs from them, send their ids in seen.`
  )
}

/**
 * Whether the same call was sent twice: the experiment that stands in the way is the very one
 * that was asked for. Then nothing is refused, and nothing changes.
 */
const isSentAgain = (clash: ExperimentClash, { id }: ExperimentWish): boolean =>
  clash.kind === "tested_already" && clash.experiment.id === id

const sentAgain = (one: Experiment): string =>
  `"${one.id}" is registered already with this subject, variation and data, so nothing was changed. ${standingWords(one)} experiment_plan_revise changes its words and its plan until it has a reading.`

const MOST_NEAREST = 3

/** The experiments on the same subject whose words are the nearest, for a last look before the work begins. */
async function nearestWords(
  db: Db,
  viewer: Viewer,
  wish: ExperimentWish
): Promise<string> {
  const { subject } = wish
  const page = await listExperiments(db, viewer, { subject, limit: 100 })
  if (page === NO_EXPERIMENT_REGISTRY) return ""
  const others = page.rows.filter(
    ({ id, imported }) => id !== wish.id && imported?.partOf === undefined
  )
  const near = nearestFirst(others, wish).slice(0, MOST_NEAREST)
  return near.length === 0
    ? ""
    : ` The nearest on "${subject}": ${near.map((one) => `"${one.id}" (${clipped(one.title, 80)}; ${verdictWords(one)})`).join(", ")}.`
}

const PART_WORDS: Record<ExperimentPart, string> = {
  verdict: "a verdict (passes, fails or unclear)",
  result: "a result, with its numbers",
}

const notWhole = (missing: readonly ExperimentPart[]): Answer<never> =>
  no(
    400,
    "not_whole",
    `An experiment that is done needs a verdict and a result. Send ${missing.map((part) => PART_WORDS[part]).join(" and ")} too.`
  )

/** What a plan says, a line for each field that was sent, under the name of the field. */
const planDetails = (wish: ExperimentWish) =>
  sentFields(
    Object.fromEntries(
      EXPERIMENT_PLAN_FIELDS.map((field) => [field, wish[field]])
    )
  )

const judgedOnSealedWeeks = (id: string): Answer<never> =>
  no(
    409,
    "judged_on_sealed_weeks",
    `"${id}" has a judge reading from weeks that are kept unseen for agents, so an agent cannot change its status, its verdict, its result, its luck or its growth. Nothing was changed. That can be done once the January test is recorded. Links, strategies and what followed can be added now: send them without a status and with nothing else.`
  )

/** Whether it says how the experiment stands, and does not only add links or what followed. */
const changesStanding = (
  old: Experiment,
  { status, verdict, result, luck, percentADay }: ExperimentStanding
): boolean =>
  status !== old.status ||
  [verdict, result, luck, percentADay].some((sent) => sent !== undefined)

const contradicts = (id: string): Answer<never> =>
  no(
    409,
    "contradicts_judge",
    `verdict: the judge reading of "${id}" says the opposite. Leave verdict out, and it is taken from that reading, or send "unclear". If the reading is wrong, correct it with experiment_reading_add first.`
  )

/**
 * Refuses to change how an experiment on the sealed weeks stands once it has a judge reading.
 * An agent could send one verdict and then the other, and learn from which one is taken what
 * the judge found. It could also set it back to running and write over what was found. So
 * nothing of that is taken, and the answer is the same whatever was sent.
 */
const sealedStanding = (
  judge: ExperimentReading | null,
  old: Experiment,
  sent: ExperimentStanding
): Answer<never> | null =>
  judge !== null && isSealed(old) && changesStanding(old, sent)
    ? judgedOnSealedWeeks(old.id)
    : null

/** An experiment, and what is to be written of how it stands: what was sent, with what the judge reading says already. */
async function toRecord(
  db: Db,
  viewer: Viewer,
  { id, strategies: _, status, ...told }: InputOf<"experiment_record_result">
): Promise<Answer<{ old: Experiment; sent: ExperimentStanding }>> {
  const old = await readExperiment(db, viewer, id)
  if (old === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
  if (!old) return noExperiment(id)
  const sent = { ...told, status: status ?? old.status }
  const readings = await listReadings(db, viewer, id)
  // A database from before migration 0017 has no readings.
  const judge =
    readings === NO_EXPERIMENT_REGISTRY ? null : standingJudge(readings)
  const refusal = sealedStanding(judge, old, sent)
  if (refusal) return refusal
  if (judge === null || isSealed(old) || status !== "done")
    return yes({ old, sent })
  const ended = endedBy(judge, old, sent)
  return contradictsReading(ended.verdict ?? null, judge.passed)
    ? contradicts(id)
    : yes({ old, sent: ended })
}

export const experimentChanges: Pick<
  Changes,
  "experiment_register" | "experiment_record_result"
> = {
  experiment_register: {
    async prepare(input, context) {
      const db = await registryDb(context)
      if (!db.ok) return db
      const wish = wishOf(input, context.via)
      // Refused here and not only by `run`: the log of changes then has no entry that failed.
      const clash = await findExperimentClash(db.value, context.viewer, wish)
      if (clash === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
      if (clash?.kind === "tested_already" && !isSentAgain(clash, wish))
        // The owner sees which tests were asked for again. The refusal holds without the note.
        await noteExperimentRepeat(
          db.value,
          context.viewer,
          clash.experiment.id,
          {
            ...{ ts: context.tools.now(), by: context.via },
            ...{ id: wish.id, title: wish.title },
          }
        ).catch((error: unknown) => {
          logError("noting that an experiment was asked for again", error)
        })
      if (clash && !isSentAgain(clash, wish)) return clashRefusal(clash, wish)
      const { from, to, source } = wish.data
      return plan(
        "Register an experiment as planned, so that nobody tests the same thing twice.",
        detail("Experiment", `${wish.id}: ${wish.title}`),
        detail("Question", wish.question),
        detail("Hypothesis", wish.hypothesis),
        detail("Subject", wish.subject),
        detail("Variation", variationWords(wish.variation)),
        detail(
          "Data",
          `${source}, from ${from ?? "its first day"} to ${to ?? "its last day"}`
        ),
        detail("Fingerprint", experimentFingerprint(wish)),
        detail("Links", linkWords(wish.links)),
        ...planDetails(wish)
      )
    },
    async run(input, context) {
      const db = await registryDb(context)
      if (!db.ok) return db
      const wish = wishOf(input, context.via)
      const answer = await registerExperiment(
        db.value,
        context.viewer,
        wish,
        context.tools.now()
      )
      if (answer === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
      if (!answer.registered)
        return answer.clash.kind === "tested_already" &&
          isSentAgain(answer.clash, wish)
          ? yes(sentAgain(answer.clash.experiment))
          : clashRefusal(answer.clash, wish)
      // It is registered, so nothing here may turn it into a failure.
      const near = await nearestWords(db.value, context.viewer, wish).catch(
        (error: unknown) => {
          logError("looking for the experiments nearest to a new one", error)
          return ""
        }
      )
      return yes(`Registered the experiment "${wish.id}" as planned.${near}`)
    },
    next: ({ id }, done) =>
      done.includes("is registered already")
        ? `experiment_read {"id":"${id}"} shows all of it.`
        : `experiment_run_start {"id":"${id}","program":"notes/..."} runs its study, and coding_start {"experiment":"${id}"} has one written first.`,
  },

  experiment_record_result: {
    async prepare(input, context) {
      const db = await registryDb(context)
      if (!db.ok) return db
      const found = await toRecord(db.value, context.viewer, input)
      if (!found.ok) return found
      const { old, sent } = found.value
      const { strategies = [] } = input
      const unlinked = await rehearsed(db.value, (tx) =>
        linkVersions(tx, context.viewer, old.id, strategies)
      )
      if (!unlinked.ok) return unlinked
      // With the time it has: a plan holds nothing that moves by itself.
      const after = experimentAfter(old, sent, old.updatedTs)
      if (!after.ok) return notWhole(after.missing)
      const next = after.experiment
      /** What was sent can be said again. What was there before cannot, when it is sealed. */
      const part = (
        label: string,
        field: keyof ExperimentStanding,
        words: string
      ) =>
        detail(
          label,
          isSealed(old) && sent[field] === undefined
            ? "Not shown to an agent"
            : words
        )
      return plan(
        "Write down how an experiment stands.",
        detail("Experiment", `${old.id}: ${old.title}`),
        detail(
          "Status",
          old.status === next.status
            ? `Still ${next.status}`
            : `From ${old.status} to ${next.status}`
        ),
        part("Verdict", "verdict", next.verdict ?? "None yet"),
        // Their first lines. The entry in the log of changes has all that was sent.
        part("Result", "result", firstLine(next.result) ?? "None yet"),
        part("Luck", "luck", firstLine(next.luck) ?? "Not said yet"),
        part(
          "Growth",
          "percentADay",
          next.percentADay === null
            ? "Not said"
            : `${String(next.percentADay)}% a day`
        ),
        part(
          "What followed",
          "followed",
          next.followed === null
            ? "Not said yet"
            : [next.followed.kind, next.followed.what].filter(Boolean).join(" ")
        ),
        detail("Links", linkWords(next.links)),
        ...sentFields({ strategies: input.strategies })
      )
    },
    async run(input, context) {
      const db = await registryDb(context)
      return db.ok
        ? allOrNothing(db.value, (tx) => recordStanding(tx, input, context))
        : db
    },
    next: ({ id, status }) => {
      switch (status) {
        case "done":
          return `To test the same on new days, experiment_register with a new id, those days in data and "followsId":"${id}".`
        case "abandoned":
          return `experiment_record_result {"id":"${id}","status":"running"} takes it up again.`
        case undefined:
          return `experiment_read {"id":"${id}"} shows how it stands.`
        case "planned":
        case "running":
          return `experiment_reading_add {"id":"${id}"} adds the numbers that came out.`
      }
    },
  },
}

async function recordStanding(
  db: Db,
  input: InputOf<"experiment_record_result">,
  { viewer, tools }: ChangeContext
): Promise<Answer<string>> {
  // Asked again: a judge reading can have come in since `prepare`.
  const found = await toRecord(db, viewer, input)
  if (!found.ok) return found
  const { old, sent } = found.value
  const answer = await recordExperimentResult(
    db,
    viewer,
    input.id,
    sent,
    tools.now()
  )
  if (answer === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
  if (!answer.recorded)
    switch (answer.problem) {
      case "no_experiment":
        return noExperiment(input.id)
      case "not_whole":
        return notWhole(answer.missing)
      case "contradicts_judge":
        return isSealed(old) ? judgedOnSealedWeeks(old.id) : contradicts(old.id)
    }
  const linked = await linkVersions(db, viewer, old.id, input.strategies ?? [])
  if (!linked.ok) return linked
  const { id, status, verdict } = answer.experiment
  // Not "is done", which would read as a yes to what an agent cannot be told.
  if (isSealed(old) && !changesStanding(old, sent))
    return yes(
      `Added what was sent to the experiment "${id}". How it stands was not touched.`
    )
  return yes(
    `Wrote down that the experiment "${id}" is ${status}${verdict === null || isSealed(old) ? "" : `, with the verdict "${verdict}"`}.`
  )
}
