import { Panel } from "@ktrader/ui/kit/panel"
import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import { Problems } from "@/components/held-back"
import { NoAnswer } from "@/components/no-answer"
import { NewExperiment } from "@/components/lab/experiments/edit/new"
import { ExperimentsLocked } from "@/components/lab/states"
import {
  ALL_EXPERIMENTS,
  followsIn,
  isPractice,
  type Params,
} from "@/lib/lab/experiments/address"
import {
  practiceExperiment,
  practiceExperiments,
} from "@/lib/lab/experiments/practice"
import type {
  ExperimentsPage,
  WholeExperiment,
} from "@/server/capabilities/experiments-read"
import { pageReading } from "@/server/pages/ask"

/** `/lab/experiments/new`, and with `?follows=<id>` the form filled in from that experiment. */
export async function LabNewExperiment({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  await connection()
  const params = await searchParams
  const followsId = followsIn(params)
  const practice = isPractice(params)
  const [list, before] = await Promise.all([
    pageReading("experiments", ALL_EXPERIMENTS),
    followsId === null ? null : pageReading("experiment", followsId),
  ])
  if (!list.ok) return <NoAnswer why={list.why} />
  if (!list.value) return <ExperimentsLocked />
  if (practice)
    return (
      <>
        <SampleNote sample="practice" />
        <NewPanel
          subjects={practiceExperiments(ALL_EXPERIMENTS).subjects}
          follows={followsId === null ? null : practiceExperiment(followsId)}
          isPractice
        />
      </>
    )
  // Without the list of subjects the form still works: the subject is typed.
  const subjects = list.value.ok ? list.value.value.subjects : []
  const follows = before?.ok && before.value?.ok ? before.value.value : null
  return (
    <div className="grid gap-6">
      {!list.value.ok && <Problems problems={[list.value.problem]} />}
      <NewPanel subjects={subjects} follows={follows} />
    </div>
  )
}

const NewPanel = ({
  subjects,
  ...form
}: {
  subjects: ExperimentsPage["subjects"]
  follows: WholeExperiment | null
  isPractice?: boolean
}) => (
  <div className="max-w-[75ch]">
    <Panel
      title="New experiment"
      explain="It is written down before its first number, so that nobody can bend the question to the answer. The first reading fixes the plan."
    >
      <NewExperiment
        subjects={subjects.map(({ subject }) => subject)}
        {...form}
      />
    </Panel>
  </div>
)
