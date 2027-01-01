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
  type Experiment,
  experimentAfter,
  experimentFingerprint,
  type ExperimentPart,
  type ExperimentStanding,
  standingJudge,
} from "@ktrader/core/experiments"
import {
  type Db,
  type ExperimentClash,
  type ExperimentWish,
  findExperimentClash,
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
import {
  clipped,
  firstLine,
  linkWords,
  NO_REGISTRY,
  noExperiment,
  registryDb,
  variationWords,
} from "./experiments-read"
import { type Changes, no } from "./handler"
import { isSealedExperiment } from "./sealed-experiments"

const wishOf = (
  { links, ...told }: InputOf<"experiment_register">,
  via: WayIn
): ExperimentWish => ({
  ...told,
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

/** A refusal is kept in the log of changes, which holds 4,000 letters of it (`approval.ts`). */
const MOST_NAMED_LETTERS = 3_000

/** Every experiment that is not in `seen`, or as many as a refusal holds, each with what sets it apart. */
function unseenWords(experiments: readonly Experiment[]): string {
  const named: string[] = []
  let letters = 0
  for (const one of experiments) {
    const { id, title, variation, verdict } = one
    const words = isSealed(one)
      ? "its verdict is not shown to an agent"
      : (verdict ?? "no verdict yet")
    const name = `"${id}" (${clipped(title, 80)}; ${clipped(variationWords(variation))}; ${words})`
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
  { subject }: Pick<ExperimentWish, "subject">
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
      `There is no experiment called "${clash.followsId}" that this one could continue.`
    )
  return no(
    409,
    "unseen_experiments",
    `Other experiments have tested "${subject}", and seen does not name all of them. Missing: ${unseenWords(clash.experiments)}. Read each with experiment_read. If this one differs from them, send their ids in seen.`
  )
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

const standingOf = ({
  id: _,
  ...standing
}: InputOf<"experiment_record_result">): ExperimentStanding => standing

const judgedOnSealedWeeks = (id: string): Answer<never> =>
  no(
    409,
    "judged_on_sealed_weeks",
    `"${id}" has a judge reading from weeks that are kept unseen for agents, so an agent cannot change its status, its verdict, its result, its luck or its growth. Nothing was changed. That can be done once the January test is recorded. Links and what followed can be added now: send them with the status that it has, and with nothing else.`
  )

/** Whether it says how the experiment stands, and does not only add links or what followed. */
const changesStanding = (
  old: Experiment,
  { status, verdict, result, luck, percentADay }: ExperimentStanding
): boolean =>
  status !== old.status ||
  [verdict, result, luck, percentADay].some((sent) => sent !== undefined)

/**
 * Refuses to change how an experiment on the sealed weeks stands once it has a judge reading.
 * An agent could send one verdict and then the other, and learn from which one is taken what
 * the judge found. It could also set it back to running and write over what was found. So
 * nothing of that is taken, and the answer is the same whatever was sent.
 */
async function sealedStanding(
  db: Db,
  viewer: Viewer,
  old: Experiment,
  sent: ExperimentStanding
): Promise<Answer<never> | null> {
  if (!isSealed(old) || !changesStanding(old, sent)) return null
  const readings = await listReadings(db, viewer, old.id)
  return readings !== NO_EXPERIMENT_REGISTRY && standingJudge(readings)
    ? judgedOnSealedWeeks(old.id)
    : null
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
      if (clash?.kind === "tested_already")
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
      if (clash) return clashRefusal(clash, wish)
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
        detail("Links", linkWords(wish.links))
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
      return answer.registered
        ? {
            ok: true,
            value: `Registered the experiment "${wish.id}" as planned.`,
          }
        : clashRefusal(answer.clash, wish)
    },
  },

  experiment_record_result: {
    async prepare(input, context) {
      const db = await registryDb(context)
      if (!db.ok) return db
      const old = await readExperiment(db.value, context.viewer, input.id)
      if (old === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
      if (!old) return noExperiment(input.id)
      // With the time it has: a plan holds nothing that moves by itself.
      const sent = standingOf(input)
      const refusal = await sealedStanding(db.value, context.viewer, old, sent)
      if (refusal) return refusal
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
        detail("Links", linkWords(next.links))
      )
    },
    async run(input, context) {
      const db = await registryDb(context)
      if (!db.ok) return db
      // Asked again: a judge reading can have come in since `prepare`.
      const old = await readExperiment(db.value, context.viewer, input.id)
      if (old === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
      if (!old) return noExperiment(input.id)
      const sent = standingOf(input)
      const refusal = await sealedStanding(db.value, context.viewer, old, sent)
      if (refusal) return refusal
      const answer = await recordExperimentResult(
        db.value,
        context.viewer,
        input.id,
        sent,
        context.tools.now()
      )
      if (answer === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
      if (answer.recorded) {
        const { id, status, verdict } = answer.experiment
        // Not "is done", which would read as a yes to what an agent cannot be told.
        if (isSealed(old) && !changesStanding(old, sent))
          return {
            ok: true,
            value: `Added what was sent to the experiment "${id}". How it stands was not touched.`,
          }
        return {
          ok: true,
          value: `Wrote down that the experiment "${id}" is ${status}${verdict === null || isSealed(old) ? "" : `, with the verdict "${verdict}"`}.`,
        }
      }
      switch (answer.problem) {
        case "no_experiment":
          return noExperiment(input.id)
        case "not_whole":
          return notWhole(answer.missing)
        case "contradicts_judge":
          if (isSealed(old)) return judgedOnSealedWeeks(old.id)
          return no(
            409,
            "contradicts_judge",
            `The judge reading of "${input.id}" says the opposite of this verdict. Send the verdict that it supports, or "unclear".`
          )
      }
    },
  },
}
