/**
 * Which experiments have a result that the seal of `packages/live/src/jobs/seal.ts` keeps
 * from the caller, and what the caller gets of such a one. The seal shuts markets. An
 * experiment says only in words which data it read, so this goes by those words, and by its
 * last day.
 *
 * A reading can be sealed on its own (`isSealedReading`): a live one goes on after the last day
 * of its experiment, and an old one may not name its days. A judge reading cannot, so no
 * verdict rests on days that the experiment does not name (`experiment_readings_within_data`,
 * migration 0017).
 *
 * Whatever shows an experiment, its readings or its steps goes through `partsShownTo`. A
 * refusal can tell a result too: one that says that a verdict contradicts the judge reading
 * names the judge's answer. So `experiments.ts` refuses every verdict on such an experiment
 * alike, and whatever adds a reading has to answer a contradiction in the same way.
 */
import type {
  DecidingNumber,
  Experiment,
  ExperimentReading,
  ExperimentStep,
} from "@ktrader/core/experiments"
import {
  type Caller,
  SEALED_WORDS,
  isSealedFor,
  sealedAfter,
} from "@ktrader/live/jobs/seal"

const DAY = 24 * 60 * 60_000

export const SEALED_RESULT = `Not shown to an agent. ${SEALED_WORDS} The owner sees the result in the Lab.`
/** In place of any other text that can hold a number from those weeks. */
export const SEALED_TEXT = `Not shown to an agent. ${SEALED_WORDS}`

/** Whether an experiment can be sealed for the caller at all. False once the January test is recorded. */
export const canBeSealed = isSealedFor

/** A length in words, and not the bars of one minute that any market is saved in: "15-minute", "5 min". */
const SHORT_IN_WORDS = /\b(?:[2-9]|1[0-5])[- ]?min/i
const BITCOIN_IN_WORDS =
  /\b(?:BTC|bitcoin|crypto|(?:every|all|several) coins?)\b/i

/** The moment after which the data of this source is sealed: of the first series that it names, or that its words mean. */
const sealedAfterOf = (source: string, caller: Caller): number =>
  Math.min(
    ...(source.toUpperCase().match(/KX[A-Z0-9]+/g) ?? []).map((series) =>
      sealedAfter(series, caller)
    ),
    SHORT_IN_WORDS.test(source) && BITCOIN_IN_WORDS.test(source)
      ? sealedAfter("KXBTC15M", caller)
      : Infinity
  )

/** Whether data of this source up to this day reach into the sealed weeks. So does a day that is not named or cannot be read, such as `infinity`. */
const reachesSealed = (
  source: string,
  lastDay: string | null,
  caller: Caller
): boolean => {
  const after = sealedAfterOf(source, caller)
  return (
    after < Infinity &&
    !(lastDay !== null && Date.parse(lastDay) + DAY <= after)
  )
}

/**
 * Data without a last day counts as sealed: nobody can tell from it that those weeks are not in
 * it. One of the old record can say so itself, whatever its data.
 */
export function isSealedExperiment(
  {
    data: { source, to },
    imported,
  }: Pick<Experiment, "data"> & Partial<Pick<Experiment, "imported">>,
  caller: Caller
): boolean {
  return (
    (canBeSealed(caller) && imported?.fromSealedWeeks === true) ||
    reachesSealed(source, to, caller)
  )
}

/** Whether a reading is kept from the caller, also where its experiment is not. */
export const isSealedReading = (
  experiment: Parameters<typeof isSealedExperiment>[0],
  { dataTo }: Pick<ExperimentReading, "dataTo">,
  caller: Caller
): boolean =>
  isSealedExperiment(experiment, caller) ||
  reachesSealed(experiment.data.source, dataTo, caller)

/** The names of the parts of a field that are left out. The others are shown. */
type Parts = readonly string[]

/** What takes the place of a field: nothing does ("shown"), a text that says so, or null. */
type Seal = "shown" | typeof SEALED_RESULT | typeof SEALED_TEXT | Parts | null

/** The parts of `decides` that are left out. */
const DECIDES_KEPT: readonly (keyof DecidingNumber)[] = ["bar", "baseline"]

/**
 * Every field of an experiment, so a new one does not compile until somebody decides. What
 * tells two tests apart stays shown, or agents would test the same thing twice.
 *
 * Of `decides` the bar and the baseline are withheld: they are numbers that somebody chose with
 * what was seen before in mind, and the plan of an old experiment was written after its
 * result. What is measured stays shown, or nobody could add the judge reading. So an agent's
 * `decides` lacks these two, whatever its type says.
 */
export const EXPERIMENT_SEAL: Readonly<Record<keyof Experiment, Seal>> = {
  id: "shown",
  title: "shown",
  question: "shown",
  hypothesis: "shown",
  subject: "shown",
  variation: "shown",
  data: "shown",
  fingerprint: "shown",
  status: "shown",
  verdict: null,
  result: SEALED_RESULT,
  luck: null,
  percentADay: null,
  followed: null,
  links: "shown",
  registeredBy: "shown",
  imported: "shown",
  repeats: "shown",
  createdTs: "shown",
  updatedTs: "shown",
  mechanism: SEALED_TEXT,
  killIf: SEALED_TEXT,
  seenBefore: SEALED_TEXT,
  knownInputs: SEALED_TEXT,
  testPlan: SEALED_TEXT,
  luckPlan: SEALED_TEXT,
  worth: SEALED_TEXT,
  decides: DECIDES_KEPT,
  followsId: "shown",
  notBefore: "shown",
  waitsFor: SEALED_TEXT,
  origin: "shown",
}

/** That there is a reading, of what and by whom is shown. What it found is not, and neither is where that stands. */
export const READING_SEAL: Readonly<Record<keyof ExperimentReading, Seal>> = {
  experimentId: "shown",
  n: "shown",
  kind: "shown",
  ts: "shown",
  addedTs: "shown",
  dataFrom: "shown",
  dataTo: "shown",
  metric: "shown",
  unit: "shown",
  value: null,
  margin: null,
  baselineValue: null,
  sampleCount: null,
  sampleDays: "shown",
  versionsTried: "shown",
  luckShare: null,
  passed: null,
  provenance: "shown",
  program: "shown",
  commit: "shown",
  runUrl: SEALED_TEXT,
  outputSha256: null,
  note: SEALED_TEXT,
  by: "shown",
  corrects: "shown",
}

export const STEP_SEAL: Readonly<Record<keyof ExperimentStep, Seal>> = {
  experimentId: "shown",
  n: "shown",
  text: SEALED_TEXT,
  notBefore: "shown",
  doneTs: "shown",
}

/** What the reader gets of a value that is not null. */
function told(value: unknown, seal: Seal | undefined): unknown {
  if (seal === "shown") return value
  if (typeof seal !== "object" || seal === null) return seal ?? null
  return Object.fromEntries(
    Object.entries(value as object).filter(([part]) => !seal.includes(part))
  )
}

/** A text says that it is withheld only where there is one. A field that `seal` does not know is withheld. */
const withhold = <T extends object>(
  row: T,
  seal: Readonly<Record<string, Seal>>
): T =>
  Object.fromEntries(
    Object.entries(row).map(([field, value]: [string, unknown]) => [
      field,
      value === null ? null : told(value, seal[field]),
    ])
  ) as unknown as T

/** The names of what is withheld. A part of a field is named `decides.bar`. */
const withheldIn = (seal: Readonly<Record<string, Seal>>): string[] =>
  Object.entries(seal).flatMap(([field, said]) => {
    if (said === "shown") return []
    if (typeof said !== "object" || said === null) return [field]
    return said.map((part) => `${field}.${part}`)
  })

/** What the seal goes by. Whatever shows a part of an experiment has to read these two with it. */
type Sealable = Pick<Experiment, "data" | "imported">

export interface ExperimentParts<E extends Sealable = Experiment> {
  /** Whole, or the fields of it that a list reads. */
  experiment: E
  readings: ExperimentReading[]
  steps: ExperimentStep[]
}

/**
 * What the caller gets of an experiment and of what hangs off it. `withheld` names every field
 * of the experiment that is kept back, whether it holds something or not, so that an empty one
 * is not taken for one that nobody filled in. It is empty when all of it is shown.
 * `withheldReadings` has the `n` of every reading whose numbers are kept back, and a reading
 * can be one of them when the experiment is shown.
 */
export function partsShownTo<E extends Sealable>(
  caller: Caller,
  {
    experiment,
    readings = [],
    steps = [],
  }: Pick<ExperimentParts<E>, "experiment"> &
    Partial<Pick<ExperimentParts, "readings" | "steps">>
): ExperimentParts<E> & { withheld: string[]; withheldReadings: number[] } {
  const isSealed = (one: ExperimentReading): boolean =>
    isSealedReading(experiment, one, caller)
  const told = {
    readings: readings.map((one) =>
      isSealed(one) ? withhold(one, READING_SEAL) : one
    ),
    withheldReadings: readings.filter(isSealed).map(({ n }) => n),
  }
  if (!isSealedExperiment(experiment, caller))
    return { experiment, steps, withheld: [], ...told }
  return {
    experiment: withhold(experiment, EXPERIMENT_SEAL),
    steps: steps.map((one) => withhold(one, STEP_SEAL)),
    withheld: withheldIn(EXPERIMENT_SEAL),
    ...told,
  }
}
