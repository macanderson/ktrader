/**
 * The commands with which an agent does research on the store of the Lab (ADR 0014): the
 * plan, the readings, the steps and the runs of an experiment, and the strategies with their
 * versions. `experiment_register`, `experiment_read` and `experiment_record_result` are in
 * `registry.ts`, and docs/agent.md, "The experiment registry", has the order of the work.
 *
 * FEW COMMANDS (the owner's decision of 1 January 2027 to build for agents): before you add
 * one, look whether an existing one can take the field. So `experiment_steps_set` also marks
 * steps as done, `strategy_retire` takes a version or the whole strategy, and a link between
 * an experiment and a version is a field of `experiment_record_result`.
 *
 * Every change here needs its line in `RESEARCH_LOG` of
 * `apps/web/server/capabilities/research-log.ts`: what the log may show an agent of it.
 */
import {
  MOST_STEPS,
  READING_KINDS,
  READING_PROVENANCES,
} from "@ktrader/core/experiments"
import { z } from "zod"

import { capability, type CapabilityContract } from "./capability"
import {
  experimentPlan,
  experimentSlug,
  experimentText,
  strategyOrVersionId,
  versionId,
} from "./research-input"

const experimentId = experimentSlug("The id that experiments_list shows.")
const strategyId = experimentSlug("The id that strategy_history_read shows.")
const measured = (what: string) =>
  z.number().nullable().optional().describe(what)
const count = (what: string) =>
  z.int().min(0).max(1_000_000_000).nullable().optional().describe(what)
const dataDay = (what: string) =>
  z.iso
    .date()
    .nullable()
    .optional()
    .describe(
      `${what} A UTC day, as 2026-11-30. Left out, it is the day of the experiment's own data, and nothing for a live reading.`
    )

const newStep = z.strictObject({
  text: experimentText(1_000),
  notBefore: z.iso
    .date()
    .nullable()
    .default(null)
    .describe("A UTC day before which it cannot be done."),
})

/** As `study.yml` in macanderson/ktrader-data asks it of each folder. */
const isDataFolder = (folder: string): boolean =>
  /^(data|data-btc-winter|notes)(\/|$)/.test(folder) &&
  !/(^|\/)\.\.?(\/|$)/.test(folder)

export const researchCapabilities = {
  experiment_plan_revise: capability({
    title: "Change the plan of an experiment",
    description:
      "Changes the plan, the question or the hypothesis of an experiment that has no reading yet. What is left out stays, and null clears a field of the plan. Once there is a reading the plan is fixed: register a new experiment with followsId instead. Its subject, variation and data never change, because they say which test it is.",
    needs: "system",
    effect: "record",
    input: z
      .strictObject({
        id: experimentId,
        question: experimentText(2_000).optional(),
        hypothesis: experimentText(1_000)
          .optional()
          .describe("One sentence with a number that can turn out wrong."),
        ...experimentPlan,
      })
      .refine(
        ({ id: _, ...changes }) =>
          Object.values<unknown>(changes).some((value) => value !== undefined),
        "Send at least one field to change, such as killIf."
      ),
  }),

  experiment_reading_add: capability({
    title: "Add a reading to an experiment",
    description:
      "Adds one measured number to an experiment. The first reading fixes the plan. kind says what it is for: learn looks at data to form an idea, judge is the one that decides, repeat measures the same once more, and live comes from a bot's trades. Every other number you looked at is a reading too. A reading is never changed or removed: a wrong one gets another of its kind with its number in corrects. The same runUrl, metric, kind and days sent again add nothing, so you can repeat a call that got no answer. After the judge, end the experiment with experiment_record_result.",
    needs: "system",
    effect: "record",
    input: z
      .strictObject({
        id: experimentId,
        kind: z.enum(READING_KINDS),
        metric: experimentText(200).describe(
          "What was measured. For the judge, the metric in decides of the plan."
        ),
        unit: experimentText(60).describe(
          "As cents, percent or percent a day."
        ),
        value: z.number().nullable().describe("Null when it has none."),
        margin: measured("How far the value can be off, in the same unit."),
        baselineValue: measured(
          "The same number for what it is compared with."
        ),
        sampleCount: count("How many trades, markets or days are behind it."),
        sampleDays: count("On how many days."),
        versionsTried: count(
          "How many versions were tried before this one, and with it."
        ),
        luckShare: z
          .number()
          .min(0)
          .max(1)
          .nullable()
          .optional()
          .describe(
            "How often luck alone does as well, after all versions tried: 0.04 for 4 in 100."
          ),
        passed: z
          .boolean()
          .nullable()
          .optional()
          .describe(
            "Whether the value reached the bar. Left out, it is worked out from decides of the plan when metric and unit are the same."
          ),
        dataFrom: dataDay("The first day of the data."),
        dataTo: dataDay("The last day of the data."),
        provenance: z
          .enum(READING_PROVENANCES)
          .default("seen")
          .describe(
            "lab when the workflow of main ran the program, as experiment_run_start has it run, from any pushed commit. It then needs program and commit, and the answer of experiment_run_start has both. Anything else is seen, and proves nothing."
          ),
        program: experimentText(400).nullable().optional(),
        commit: experimentText(64).nullable().optional(),
        runUrl: experimentText(500).describe(
          "The address of the run that measured it. Without a run, the path or the address where the number stands."
        ),
        outputSha256: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .nullable()
          .optional()
          .describe("The SHA-256 of what the run wrote."),
        note: experimentText(4_000).nullable().optional(),
        corrects: z
          .int()
          .min(1)
          .nullable()
          .optional()
          .describe(
            "The n of the wrong reading that this one takes the place of."
          ),
      })
      .refine(
        ({ dataFrom, dataTo }) => !dataFrom || !dataTo || dataFrom <= dataTo,
        { path: ["dataTo"], error: "It is before dataFrom. Swap the two days." }
      )
      .refine(
        ({ provenance, program, commit }) =>
          provenance !== "lab" || (!!program && !!commit),
        {
          path: ["provenance"],
          error:
            'lab needs program and commit of the run. Send both, or send "seen".',
        }
      ),
  }),

  experiment_steps_set: capability({
    title: "Write the steps of an experiment",
    description:
      'Writes down what is still to do on the way to an answer, in order, and marks steps as done. add puts new ones behind those that are there, and sent twice it adds them twice. steps takes the place of the whole list, and a step that is done has to stay in it with the same text. done marks steps by their number, and needs no list: {"id":"its-id","done":[1]}. experiment_read shows them.',
    needs: "system",
    effect: "record",
    input: z
      .strictObject({
        id: experimentId,
        add: z.array(newStep).min(1).max(MOST_STEPS).optional(),
        steps: z.array(newStep).max(MOST_STEPS).optional(),
        done: z
          .array(z.int().min(1).max(MOST_STEPS))
          .min(1)
          .max(MOST_STEPS)
          .optional()
          .describe("The numbers of steps that are done, counted from 1."),
      })
      .refine(
        ({ add, steps, done }) =>
          add !== undefined || steps !== undefined || done !== undefined,
        "Send add, steps or done."
      )
      .refine(
        ({ add, steps }) => add === undefined || steps === undefined,
        "Send add or steps, not both: steps is the whole list."
      ),
  }),

  // `power`, like `coding_start`: it sets something going that works by itself.
  experiment_run_start: capability({
    title: "Run the study of an experiment",
    description:
      "Runs a study program on GitHub with the Study workflow of macanderson/ktrader-data, sets the experiment to running and answers with the address of the run. The program has to be pushed there, with a PLAN.md above it that names the experiment in a line Experiment: `its-id` and holds its hypothesis word for word. It is refused otherwise. To have the program written first, use coding_start with experiment. When the run is over, send its numbers with experiment_reading_add and the address as runUrl.",
    needs: "system",
    effect: "power",
    input: z.strictObject({
      id: experimentId,
      program: z
        .string()
        .regex(
          /^(?!.*\/\.{0,2}\/)notes\/\S+\.py$/,
          "The program is a .py file under notes/, without spaces, such as notes/sample/run.py. One of macanderson/ktrader has no plan that names an experiment."
        )
        .max(400)
        .describe("Its path in macanderson/ktrader-data."),
      commit: z
        .string()
        .regex(
          /^[0-9a-f]{40}$/,
          "All 40 characters of a pushed commit: git rev-parse HEAD."
        )
        .optional()
        .describe(
          "The pushed commit that holds the program. Left out, the newest of main. Send it also to run the same once more within 10 minutes."
        ),
      arguments: z
        .string()
        .trim()
        .max(1_000)
        .refine(
          (sent) => !sent.split(/\s+/).includes("january"),
          "The weeks that are held back are not opened by the workflow. Leave january out."
        )
        .optional()
        .describe("What the program is given, with spaces in between."),
      data: z
        .string()
        .trim()
        .max(1_000)
        .refine(
          (sent) => sent === "" || sent.split(/\s+/).every(isDataFolder),
          "Name folders under data/, data-btc-winter/ or notes/, without . or .. in their path."
        )
        .optional()
        .describe(
          "The data folders it reads, with spaces in between. Left out, the average and the quotes of Kalshi."
        ),
    }),
  }),

  strategy_history_read: capability({
    title: "Read a strategy with its versions",
    description:
      "Without id: every strategy of the store in a line, with its newest version. With the id of a version, such as above-98@2: that one with its body as data. With the id of a strategy: the strategy, what it bets on, its versions in order with their rule in words, the experiments that speak for or against each, and the newest results of each from the nightly test, backtests and bots. strategy_read has every number of one rule.",
    needs: "system",
    effect: "read",
    input: z.strictObject({
      id: strategyOrVersionId
        .nullable()
        .default(null)
        .describe(
          "A strategy, as above-98, or one version of it, as above-98@2. Null for a list of all."
        ),
      bodies: z
        .boolean()
        .default(false)
        .describe(
          "true for the body of each version as data. Of many versions they do not fit into one answer: ask for one version by its id instead."
        ),
    }),
  }),

  strategy_register: capability({
    title: "Register a strategy",
    description:
      "Adds a strategy to the store: what it bets on and who pays. It has no version yet and trades nowhere. Add its first one with strategy_version_add. Look with strategy_history_read first: another rule for the same bet is a version, not a new strategy.",
    needs: "system",
    effect: "record",
    input: z.strictObject({
      id: experimentSlug("A short name of your choice for this strategy."),
      name: experimentText(200),
      thesis: experimentText(4_000).describe("What it bets on, and why."),
      payer: experimentText(1_000)
        .nullable()
        .default(null)
        .describe("Who loses what it earns. Null when nobody knows."),
      contractTypeId: experimentSlug(
        "What it trades, as contractTypeId in the body of its versions."
      ),
      originExperimentId: experimentSlug("The experiment that it came from.")
        .nullable()
        .default(null),
    }),
  }),

  strategy_version_add: capability({
    title: "Add a version to a strategy",
    description:
      "Adds the next version of a strategy, not published yet. The body is the rule as data: what strategy_read shows under rule, without size, and with schemaVersion 1 and contractTypeId. strategy_history_read with the id of a version shows its body, to change and send. A body that cannot trade is refused with every bad field by name. The same body again adds nothing. experimentId links the version to the experiment that it came out of.",
    needs: "system",
    effect: "record",
    input: z.strictObject({
      strategyId,
      body: z.record(z.string(), z.unknown()),
      name: experimentText(200).describe("What sets it apart, in a few words."),
      // Not `experimentText`: what is written down is read again by this, its default too.
      note: z.string().trim().max(4_000).default(""),
      parentVersionId: versionId("The version that it was made from.")
        .nullable()
        .default(null),
      experimentId: experimentSlug("The experiment that it came out of.")
        .nullable()
        .default(null),
    }),
  }),

  strategy_version_publish: capability({
    title: "Publish a version of a strategy",
    description:
      "Marks a version as published, so that it can be chosen. It changes no bot and starts nothing. A published version never changes: another rule is a new version.",
    needs: "system",
    effect: "record",
    input: z.strictObject({
      versionId: versionId("The version, as strategy_history_read shows it."),
    }),
  }),

  strategy_retire: capability({
    title: "Retire a strategy or one version of it",
    description:
      "Takes something out of use for everybody who does not have it yet. With the id of a version, such as above-98@2, that version is withdrawn. With the id of a strategy, all of it is retired. Nothing is removed, and a bot that trades it goes on.",
    needs: "system",
    effect: "record",
    input: z.strictObject({
      id: strategyOrVersionId,
      why: experimentText(1_000).describe("Why nobody should take it up."),
    }),
  }),
} as const satisfies Record<string, CapabilityContract>
