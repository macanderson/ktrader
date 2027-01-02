"use client"

/**
 * What the owner does with an experiment on its own page. Which of it is there follows from
 * how the experiment stands (`controlsOf`), and each part is one form that asks for one
 * capability. What only an agent does, such as adding a version to a strategy, has no form.
 */
import { buttonVariants } from "@ktrader/ui/components/button"
import { Explain } from "@ktrader/ui/kit/explain"
import { SelectField } from "@ktrader/ui/kit/field"
import { Folded } from "@ktrader/ui/kit/folded"
import Link from "next/link"
import * as React from "react"

import { newExperimentPath } from "@/lib/lab/experiments/address"
import {
  draftOf,
  type Ending,
  endInput,
  readingInput,
  replaceable,
  reviseInput,
  stepsInput,
  studyInput,
} from "@/lib/lab/experiments/edit/commands"
import { controlsOf } from "@/lib/lab/experiments/edit/controls-of"
import {
  type Draft,
  type FieldSpec,
  PLAN,
  READING,
  STUDY,
  WORDS,
} from "@/lib/lab/experiments/edit/fields"
import { VERDICT_WORDS } from "@/lib/lab/experiments/words"
import { valueWords } from "@/lib/lab/results/words"
import type { WholeExperiment } from "@/server/capabilities/experiments-read"

import { LabFields, LabForm } from "./form"
import { useChange } from "./send"

interface Part {
  experiment: WholeExperiment
  isPractice: boolean
}

export function ExperimentControls({ experiment: one, isPractice }: Part) {
  const can = controlsOf(one)
  const part = { experiment: one, isPractice }
  return (
    <section aria-labelledby="lab-controls">
      <div className="mb-3 flex items-center gap-1">
        <h3 id="lab-controls" className="font-semibold">
          Go on
        </h3>
        <Explain about="Go on">
          Everything here happens at once and stands in the changes of the Lab
          afterwards. Agents can do the same.
        </Explain>
      </div>
      <div className="grid justify-items-start gap-3 [&>*]:w-full">
        {can.work && (
          <Folded title="Let an agent work on it">
            <StartCoding {...part} />
          </Folded>
        )}
        {can.work && (
          <Folded title="Run its study">
            <StartStudy {...part} />
          </Folded>
        )}
        {can.plan && (
          <Folded title="Change the plan">
            {/* It begins anew once the experiment is another than before. */}
            <RevisePlan key={one.changed} {...part} />
          </Folded>
        )}
        {can.steps && (
          <Folded title="Add or finish steps">
            <Steps {...part} />
          </Folded>
        )}
        {can.reading && (
          <Folded title="Add a reading">
            <AddReading {...part} />
          </Folded>
        )}
        {can.end && (
          <Folded title="Write down how it stands">
            <End key={one.changed} {...part} />
          </Folded>
        )}
        <Folded title="Write down what followed">
          <Followed {...part} />
        </Folded>
        <Folded title="Link a strategy version">
          <LinkVersion {...part} />
        </Folded>
        <Link
          href={newExperimentPath(one.id, isPractice)}
          className={`${buttonVariants({ variant: "outline" })} w-fit! touch-target`}
        >
          Test it on new days
        </Link>
      </div>
    </section>
  )
}

function StartCoding({ experiment: { id }, isPractice }: Part) {
  const { change, ...state } = useChange(isPractice)
  const [draft, setDraft] = React.useState<Draft>({})
  const [isStarted, setStarted] = React.useState(false)
  return (
    <LabForm
      {...state}
      label="Let an agent work on it"
      button="Start a coding session"
      onSubmit={() => {
        const task = draft.task?.trim()
        void change("coding_start", {
          ok: true,
          input: { experiment: id, ...(task && { task }) },
        }).then(({ ok }) => setStarted(ok))
      }}
    >
      <p className="text-ui">
        A session gets this experiment with its plan, writes the study, runs it
        and writes down what comes out.
      </p>
      <LabFields fields={TASK} draft={draft} onChange={setDraft} />
      {isStarted && (
        <p role="status" className="text-ui font-medium">
          Started. It adds its numbers here by itself.
        </p>
      )}
    </LabForm>
  )
}
const TASK: readonly FieldSpec[] = [
  {
    ...{ name: "task", label: "What it should know besides", kind: "text" },
    most: 50_000,
  },
]

function StartStudy({ experiment: { id }, isPractice }: Part) {
  const { change, ...state } = useChange(isPractice)
  const [draft, setDraft] = React.useState<Draft>({})
  return (
    <LabForm
      {...state}
      label="Run its study"
      button="Run the study"
      onSubmit={() =>
        void change("experiment_run_start", studyInput(id, draft))
      }
    >
      <LabFields fields={STUDY} draft={draft} onChange={setDraft} />
    </LabForm>
  )
}

function RevisePlan({ experiment: one, isPractice }: Part) {
  const { change, ...state } = useChange(isPractice)
  const [draft, setDraft] = React.useState<Draft>(() => draftOf(one))
  return (
    <LabForm
      {...state}
      label="Change the plan"
      button="Save the plan"
      onSubmit={() =>
        void change("experiment_plan_revise", reviseInput(one, draft))
      }
    >
      <LabFields
        fields={[...WORDS, ...PLAN]}
        draft={draft}
        onChange={setDraft}
      />
    </LabForm>
  )
}

const NEW_STEPS: readonly FieldSpec[] = [
  { name: "steps", label: "New steps, a line each", kind: "text" },
]

function Steps({ experiment: one, isPractice }: Part) {
  const { change, ...state } = useChange(isPractice)
  const [draft, setDraft] = React.useState<Draft>({})
  const open = (one.steps ?? []).filter(({ done }) => done === null)
  const [picked, setPicked] = React.useState("")
  const step = open.find(({ n }) => String(n) === picked) ?? open[0]
  return (
    <div className="grid gap-6">
      {step && (
        <LabForm
          {...state}
          // Said once, below the form that adds steps, when there are both.
          problem={null}
          label="Mark a step as done"
          button="Mark as done"
          onSubmit={() =>
            void change("experiment_steps_set", {
              ok: true,
              input: { id: one.id, done: [step.n] },
            })
          }
        >
          <SelectField
            label="Step"
            value={String(step.n)}
            onChange={setPicked}
            choices={open.map(({ n, text }) => ({
              value: String(n),
              label: `${n}. ${text}`,
            }))}
          />
        </LabForm>
      )}
      <LabForm
        {...state}
        label="Add steps"
        button="Add the steps"
        onSubmit={() =>
          void change(
            "experiment_steps_set",
            stepsInput(one.id, draft.steps ?? "")
          ).then(({ ok }) => {
            if (ok) setDraft({})
          })
        }
      >
        <LabFields fields={NEW_STEPS} draft={draft} onChange={setDraft} />
      </LabForm>
    </div>
  )
}

const takesThePlaceOf = (
  readings: NonNullable<WholeExperiment["readings"]>
): FieldSpec => ({
  ...{ name: "corrects", label: "Takes the place of", kind: "choice" },
  hint: "For a reading that was wrong. It stays in the list, and this one counts instead.",
  choices: [
    { value: "", label: "None, it is a new one" },
    ...readings.map((old) => ({
      value: String(old.n),
      label: `${old.n}. ${old.metric}: ${valueWords(old)}`,
    })),
  ],
})

function AddReading({ experiment: one, isPractice }: Part) {
  const { change, ...state } = useChange(isPractice)
  const empty: Draft = {
    metric: one.decides?.metric ?? "",
    unit: one.decides?.unit ?? "",
  }
  const [draft, setDraft] = React.useState(empty)
  const wrong = replaceable(one, draft)
  return (
    <LabForm
      {...state}
      label="Add a reading"
      button="Add the reading"
      onSubmit={() =>
        void change("experiment_reading_add", readingInput(one, draft)).then(
          ({ ok }) => {
            if (ok) setDraft(empty)
          }
        )
      }
    >
      <p className="text-ui">
        A reading is never changed or removed, and the first one fixes the plan.
      </p>
      <LabFields
        fields={
          wrong.length === 0 ? READING : [...READING, takesThePlaceOf(wrong)]
        }
        draft={draft}
        onChange={setDraft}
      />
    </LabForm>
  )
}

const OUTCOME: readonly FieldSpec[] = [
  {
    ...{ name: "result", label: "Result", kind: "text", most: 20_000 },
    hint: "What came out, with its numbers. The first line is what the list shows. For one that is abandoned, why.",
  },
  {
    ...{ name: "luck", label: "Luck alone", kind: "text", most: 2_000 },
    hint: "How likely luck alone does as well, after all versions that were tried.",
  },
]

function End({ experiment: one, isPractice }: Part) {
  const { change, ...state } = useChange(isPractice)
  const hasJudge = (one.judgedBy ?? null) !== null
  const [status, setStatus] = React.useState<Ending["status"]>(
    one.status === "done" || one.status === "abandoned" ? "running" : "done"
  )
  const [verdict, setVerdict] = React.useState<
    "" | "passes" | "fails" | "unclear"
  >("")
  const [draft, setDraft] = React.useState<Draft>({})
  return (
    <LabForm
      {...state}
      label="Write down how it stands"
      button="Write it down"
      onSubmit={() =>
        void change(
          "experiment_record_result",
          endInput(
            one.id,
            {
              ...{ status, verdict: verdict || null },
              ...{ result: draft.result ?? "", luck: draft.luck ?? "" },
            },
            hasJudge
          )
        )
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label="It is"
          value={status}
          onChange={setStatus}
          choices={[
            { value: "done", label: "Done" },
            { value: "running", label: "Running" },
            { value: "abandoned", label: "Abandoned" },
          ]}
        />
        {status === "done" && (
          <SelectField
            label="Verdict"
            value={verdict}
            onChange={setVerdict}
            choices={[
              {
                value: "",
                label: hasJudge
                  ? "What the reading that decides says"
                  : "Choose one",
              },
              ...(["passes", "fails", "unclear"] as const).map((value) => ({
                value,
                label: VERDICT_WORDS[value],
              })),
            ]}
          />
        )}
      </div>
      {status !== "running" && (
        <LabFields fields={OUTCOME} draft={draft} onChange={setDraft} />
      )}
    </LabForm>
  )
}

const FOLLOWED: readonly FieldSpec[] = [
  {
    ...{ name: "kind", label: "What followed", kind: "choice" },
    choices: [
      { value: "nothing", label: "Nothing" },
      { value: "candidate", label: "A candidate" },
      { value: "version", label: "A strategy version" },
      { value: "change", label: "Another change" },
    ],
  },
  {
    ...{ name: "what", label: "Which one", kind: "line", most: 200 },
    hint: "The name of the candidate, the version or the change, such as above-98@2.",
  },
]

function Followed({ experiment: { id }, isPractice }: Part) {
  const { change, ...state } = useChange(isPractice)
  const [draft, setDraft] = React.useState<Draft>({})
  const kind = draft.kind ?? "nothing"
  const what = draft.what?.trim()
  return (
    <LabForm
      {...state}
      label="Write down what followed"
      button="Save what followed"
      onSubmit={() =>
        void change("experiment_record_result", {
          ok: true,
          input: {
            id,
            followed: { kind, ...(what && kind !== "nothing" && { what }) },
          },
        }).then(({ ok }) => {
          if (ok) setDraft({})
        })
      }
    >
      <LabFields
        fields={kind === "nothing" ? FOLLOWED.slice(0, 1) : FOLLOWED}
        draft={draft}
        onChange={setDraft}
      />
    </LabForm>
  )
}

const LINK: readonly FieldSpec[] = [
  {
    ...{ name: "versionId", label: "Version", kind: "line", most: 90 },
    hint: "As the Strategies tab names it in its address, with its number: above-98@2.",
  },
  {
    ...{ name: "role", label: "The experiment", kind: "choice" },
    choices: [
      { value: "tests", label: "Tests it" },
      { value: "produced", label: "Led to it" },
      { value: "argues_against", label: "Speaks against it" },
    ],
  },
]

function LinkVersion({ experiment: { id }, isPractice }: Part) {
  const { change, ...state } = useChange(isPractice)
  const [draft, setDraft] = React.useState<Draft>({})
  const versionId = draft.versionId?.trim() ?? ""
  return (
    <LabForm
      {...state}
      label="Link a strategy version"
      button="Link the version"
      onSubmit={() =>
        void change(
          "experiment_record_result",
          versionId === ""
            ? { ok: false, problem: 'Fill in "Version".' }
            : {
                ok: true,
                input: {
                  id,
                  strategies: [{ versionId, role: draft.role ?? "tests" }],
                },
              }
        ).then(({ ok }) => {
          if (ok) setDraft({})
        })
      }
    >
      <LabFields fields={LINK} draft={draft} onChange={setDraft} />
    </LabForm>
  )
}
