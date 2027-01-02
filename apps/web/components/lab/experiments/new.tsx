import { Panel } from "@ktrader/ui/kit/panel"
import { connection } from "next/server"

import { Problems } from "@/components/held-back"
import { NoAnswer } from "@/components/no-answer"
import { NewExperiment } from "@/components/lab/experiments/edit/new"
import { ExperimentsLocked } from "@/components/lab/states"
import {
  ALL_EXPERIMENTS,
  followsIn,
  type Params,
} from "@/lib/lab/experiments/address"
import { pageReading } from "@/server/pages/ask"

/** `/lab/experiments/new`, and with `?follows=<id>` the form filled in from that experiment. */
export async function LabNewExperiment({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  await connection()
  const followsId = followsIn(await searchParams)
  const [list, before] = await Promise.all([
    pageReading("experiments", ALL_EXPERIMENTS),
    followsId === null ? null : pageReading("experiment", followsId),
  ])
  if (!list.ok) return <NoAnswer why={list.why} />
  if (!list.value) return <ExperimentsLocked />
  // Without the list of subjects the form still works: the subject is typed.
  const subjects = list.value.ok ? list.value.value.subjects : []
  const follows = before?.ok && before.value?.ok ? before.value.value : null
  return (
    <div className="grid max-w-[75ch] gap-6">
      {!list.value.ok && <Problems problems={[list.value.problem]} />}
      <Panel
        title="New experiment"
        explain="It is written down before its first number, so that nobody can bend the question to the answer. The first reading fixes the plan."
      >
        <NewExperiment
          subjects={subjects.map(({ subject }) => subject)}
          follows={follows}
        />
      </Panel>
    </div>
  )
}
