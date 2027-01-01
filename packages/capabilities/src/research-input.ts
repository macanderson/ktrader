/**
 * The fields that the commands of the Lab share: an experiment, its plan and the versions of
 * a strategy. `registry.ts` has the commands on experiments from before the plan, and
 * `research.ts` all the others.
 */
import {
  DECIDING_DIRECTIONS,
  EXPERIMENT_SLUG,
  sameVariationKeys,
} from "@ktrader/core/experiments"
import { EXPERIMENT_STRATEGY_ROLES } from "@ktrader/core/strategy/record"
import { z } from "zod"

/** The registry began on the last day of 2026, and the files before it got no line after this day (the owner's decision of 1 January 2027). */
const LAST_OLD_DAY = "2027-01-01"
export const experimentSlug = (what: string) =>
  z
    .string()
    .regex(EXPERIMENT_SLUG)
    .max(80)
    .describe(
      `${what} Lower case, with hyphens between the words: fast-exit-65.`
    )
export const experimentText = (most: number) =>
  z.string().trim().min(1).max(most)
export const experimentDay = (what: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .default(null)
    .describe(`${what} A day in UTC, as 2026-11-30. Null for an open end.`)
export const experimentAddresses = z
  .array(z.string().trim().min(1).max(500))
  .max(50)
export const experimentLinks = z
  .strictObject({
    issue: experimentText(500).optional().describe("The address of its issue."),
    pullRequests: experimentAddresses.optional(),
    notes: experimentText(500)
      .optional()
      .describe("The path of its notes in the private data repository."),
    runs: experimentAddresses
      .optional()
      .describe("The addresses of the runs that worked it out."),
  })
  .describe("Where the rest about the experiment is.")
export const experimentVariation = z
  .record(
    z.string().min(1).max(80),
    z.union([z.string().max(400), z.number(), z.boolean()])
  )
  .refine((variation) => Object.keys(variation).length <= 40, {
    error: "A variation has 40 keys at most.",
  })
  .refine((variation) => sameVariationKeys(variation).length === 0, {
    error:
      "Two keys of the variation differ only in capitals or spaces. Use one of them.",
  })
  .describe(
    'What sets this experiment apart from the others on its subject, as a flat object of texts, numbers and yes or no: {"exit":"bid<=65","delaySeconds":1}.'
  )
export const experimentData = z
  .strictObject({
    source: experimentText(200).describe(
      "Which data it reads, by the name that the other experiments use for it."
    ),
    from: experimentDay("The first day it reads."),
    to: experimentDay("The last day it reads."),
  })
  .describe("The data that the experiment reads.")
export const experimentImport = z
  .strictObject({
    file: experimentText(300).describe(
      "The path in the private data repository."
    ),
    line: z.int().min(1).max(100_000),
    date: z.iso
      .date()
      .refine((day) => day <= LAST_OLD_DAY, {
        error: `The old record ends on ${LAST_OLD_DAY}. Register what began later with experiment_register.`,
      })
      .describe("The day of the record in UTC, as 2026-12-30."),
    partOf: experimentSlug(
      "The id of the study that this line is one variant of."
    ).optional(),
    fromSealedWeeks: z
      .boolean()
      .optional()
      .describe("Its result rests on the weeks that are shut for agents."),
  })
  .describe("Where it stands in the old record.")

const planText = (what: string) =>
  experimentText(4_000).nullable().optional().describe(what)

/** `ExperimentPlan` as a command takes it. Nobody has to send a field yet. Null clears one. */
export const experimentPlan = {
  mechanism: planText("Why it should pay, and who pays."),
  killIf: planText("What proves the hypothesis wrong, with its number."),
  seenBefore: planText(
    "What you have seen of this data or this idea already. Say so when it is nothing."
  ),
  knownInputs: planText(
    "The inputs, and how old each one is at the moment it is used."
  ),
  testPlan: planText("How it is tested, step by step."),
  luckPlan: planText(
    "How luck is told from an edge, with the number of versions that you will try."
  ),
  worth: planText("What it is worth when it holds."),
  decides: z
    .strictObject({
      metric: experimentText(200),
      unit: experimentText(60),
      bar: z.number(),
      direction: z.enum(DECIDING_DIRECTIONS),
      baseline: experimentText(400)
        .nullable()
        .default(null)
        .describe("What the number is compared with, in words."),
    })
    .nullable()
    .optional()
    .describe(
      'The one number that decides, and its bar: {"metric":"net per contract","unit":"cents","bar":1,"direction":"at_least"}. A reading with this metric and unit is then held against the bar for you.'
    ),
  followsId: experimentSlug(
    "The experiment that this one continues, such as the same test on new days."
  )
    .nullable()
    .optional(),
  notBefore: z.iso
    .date()
    .nullable()
    .optional()
    .describe("A UTC day before which it cannot start, as 2026-11-30."),
  waitsFor: planText("What has to be there first."),
  origin: experimentText(500)
    .nullable()
    .optional()
    .describe("The address of the issue that it came from."),
}

/** A version of a strategy in the store, such as `above-98@2`. */
export const VERSION_ID = /^[a-z0-9]+(-[a-z0-9]+)*@[1-9]\d{0,5}$/
export const versionId = (what: string) =>
  z
    .string()
    .regex(VERSION_ID, "A version is named like above-98@2.")
    .max(90)
    .describe(`${what} Such as above-98@2.`)

/** One pattern and no union: a union answers "Invalid input" and not what is wrong. */
export const strategyOrVersionId = z
  .string()
  .regex(
    /^[a-z0-9]+(-[a-z0-9]+)*(@[1-9]\d{0,5})?$/,
    "Send the id of a strategy, such as above-98, or of one version, such as above-98@2."
  )
  .max(90)
  .describe("A strategy, as above-98, or one version of it, as above-98@2.")

/** The versions that an experiment speaks for or against. */
export const experimentVersions = z
  .array(
    z.strictObject({
      versionId: versionId("A version that strategy_history_read shows."),
      role: z
        .enum(EXPERIMENT_STRATEGY_ROLES)
        .describe(
          "tests: the experiment tests it. produced: it came out of the experiment. argues_against: the result speaks against it."
        ),
    })
  )
  .min(1)
  .max(50)
