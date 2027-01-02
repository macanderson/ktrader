/**
 * What the log of changes may show an agent of each command about experiments and strategies,
 * when it is about an experiment whose result is kept from agents (`sealed-experiments.ts`).
 * It is the one list: `sealed-changes.ts` goes by it wherever an agent reads what was sent to a
 * command or what came of it, in `approvals_list`, `changes_list`, the brief of the shepherd
 * and `shepherd_read`.
 *
 * To add a command or a field: add its line here. The types ask for it, and
 * `research-log.test.ts` fails for a command that names an experiment in another field. Write
 * "kept" for every field that can hold a number, a verdict or a text about a result.
 */
import type { ChangeName, InputOf } from "@ktrader/capabilities/registry"
import type { ExperimentPlan } from "@ktrader/core/experiments"

type Said = "shown" | "kept"

/** Every command that writes to the store of the Lab, and the one that lets a session work on an experiment. */
export type ResearchChange = Extract<
  ChangeName,
  `experiment_${string}` | `strategy_${string}` | "coding_start"
>

/** The experiment that a call is about. `dataTo` is there for a reading, which can be kept on its own. */
export interface About {
  id: string
  dataTo?: string | null
}

export interface LogRule<Name extends ResearchChange> {
  /** "nothing": it is about no experiment. "always": what is kept is kept whatever it is about. */
  about:
    | "nothing"
    | "always"
    | ((sent: Readonly<Record<string, unknown>>) => About | null)
  fields: Readonly<Record<keyof InputOf<Name>, Said>>
  /** The labels of its lines that are shown. Left out, they are the names of its fields (`sentFields`). */
  lines?: readonly string[] | "all"
  /** "refusals_kept": what came of one that was made is shown, and a refusal is not, whatever it is about. */
  outcome: Said | "refusals_kept"
}

const byField =
  (field: string) =>
  (sent: Readonly<Record<string, unknown>>): About | null => {
    const id = sent[field]
    // Without the field nobody knows what it is about, so it is kept: see `isKept`.
    return id === null ? null : { id: String(id) }
  }

/** As `EXPERIMENT_SEAL` has them. */
const PLAN: Readonly<Record<keyof ExperimentPlan, Said>> = {
  mechanism: "kept",
  killIf: "kept",
  seenBefore: "kept",
  knownInputs: "kept",
  testPlan: "kept",
  luckPlan: "kept",
  worth: "kept",
  decides: "kept",
  followsId: "shown",
  notBefore: "shown",
  waitsFor: "kept",
  origin: "shown",
}

export const RESEARCH_LOG: {
  readonly [Name in ResearchChange]: LogRule<Name>
} = {
  experiment_register: {
    about: byField("id"),
    fields: {
      id: "shown",
      title: "shown",
      question: "shown",
      hypothesis: "shown",
      subject: "shown",
      variation: "shown",
      data: "shown",
      links: "shown",
      seen: "shown",
      ...PLAN,
    },
    lines: [
      "Experiment",
      "Question",
      "Hypothesis",
      "Subject",
      "Variation",
      "Data",
      "Fingerprint",
      "Links",
    ],
    // A refusal named the verdicts of other experiments once.
    outcome: "refusals_kept",
  },
  experiment_record_result: {
    about: byField("id"),
    fields: {
      id: "shown",
      status: "shown",
      links: "shown",
      verdict: "kept",
      result: "kept",
      luck: "kept",
      percentADay: "kept",
      followed: "kept",
      strategies: "kept",
    },
    lines: ["Experiment", "Status", "Links"],
    outcome: "kept",
  },
  // Results of the old record, some of them from the weeks that are kept from agents.
  experiment_import: {
    about: "always",
    fields: { experiments: "kept", marks: "kept" },
    // It only counts and names files.
    lines: "all",
    outcome: "shown",
  },
  experiment_plan_revise: {
    about: byField("id"),
    fields: { id: "shown", question: "shown", hypothesis: "shown", ...PLAN },
    outcome: "shown",
  },
  experiment_reading_add: {
    about: ({ id, kind, dataTo }) => ({
      id: String(id),
      ...((typeof dataTo === "string" || dataTo === null) && { dataTo }),
      // A live one that does not name its last day can hold any.
      ...(dataTo === undefined && kind === "live" && { dataTo: null }),
    }),
    fields: {
      id: "shown",
      kind: "shown",
      metric: "shown",
      unit: "shown",
      value: "kept",
      margin: "kept",
      baselineValue: "kept",
      sampleCount: "kept",
      sampleDays: "shown",
      versionsTried: "shown",
      luckShare: "kept",
      passed: "kept",
      dataFrom: "shown",
      dataTo: "shown",
      provenance: "shown",
      program: "shown",
      commit: "shown",
      runUrl: "kept",
      outputSha256: "kept",
      note: "kept",
      corrects: "shown",
    },
    outcome: "kept",
  },
  experiment_steps_set: {
    about: byField("id"),
    fields: { id: "shown", add: "kept", steps: "kept", done: "shown" },
    outcome: "shown",
  },
  experiment_run_start: {
    about: byField("id"),
    fields: {
      id: "shown",
      program: "shown",
      commit: "shown",
      arguments: "shown",
      data: "shown",
    },
    outcome: "shown",
  },
  // That a strategy or a version came of an experiment tells how that one ended.
  strategy_register: {
    about: byField("originExperimentId"),
    fields: {
      id: "shown",
      name: "shown",
      thesis: "shown",
      payer: "shown",
      contractTypeId: "shown",
      originExperimentId: "kept",
    },
    outcome: "shown",
  },
  strategy_version_add: {
    about: byField("experimentId"),
    fields: {
      strategyId: "shown",
      body: "shown",
      name: "shown",
      note: "shown",
      parentVersionId: "shown",
      experimentId: "kept",
    },
    outcome: "shown",
  },
  strategy_version_publish: {
    about: "nothing",
    fields: { versionId: "shown" },
    outcome: "shown",
  },
  strategy_retire: {
    about: "nothing",
    fields: { id: "shown", why: "shown" },
    outcome: "shown",
  },
  strategy_delete: {
    about: "nothing",
    fields: {
      strategies: "shown",
      reason: "shown",
      expected: "shown",
      expectedPercentADay: "shown",
      experiment: "shown",
    },
    lines: "all",
    outcome: "shown",
  },
  // What users read of a strategy, and who they are. No result is in it.
  strategy_share: {
    about: "nothing",
    fields: {
      ...{ strategy: "shown", isForAll: "shown", users: "shown" },
      ...{ name: "shown", explanation: "shown", seen: "shown" },
      ...{ reason: "shown", expected: "shown" },
      ...{ expectedPercentADay: "shown", experiment: "shown" },
    },
    lines: "all",
    outcome: "shown",
  },
  strategy_restore: {
    about: "nothing",
    fields: {
      strategies: "shown",
      reason: "shown",
      expected: "shown",
      expectedPercentADay: "shown",
      experiment: "shown",
    },
    lines: "all",
    outcome: "shown",
  },
  coding_start: {
    about: "nothing",
    fields: {
      title: "shown",
      task: "shown",
      experiment: "shown",
      repository: "shown",
      base: "shown",
      model: "shown",
      effort: "shown",
    },
    lines: "all",
    outcome: "shown",
  },
}

/** The same without the type of each input: what the log holds can be from another version of the app. */
export interface AnyLogRule {
  about: LogRule<ResearchChange>["about"]
  fields: Readonly<Record<string, Said>>
  lines?: readonly string[] | "all"
  outcome: LogRule<ResearchChange>["outcome"]
}
export const logRuleOf = (capability: string): AnyLogRule | null =>
  Object.hasOwn(RESEARCH_LOG, capability)
    ? RESEARCH_LOG[capability as ResearchChange]
    : null
