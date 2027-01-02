/** What the store of the Lab knows of one version: its days, what is new in it and its experiments. */
import type { ExperimentStrategyRole } from "@ktrader/core/strategy/record"
import Link from "next/link"
import * as React from "react"

import { ExperimentState } from "@/components/lab/experiments/list-view"
import { experimentPath } from "@/lib/lab/experiments/address"
import { ROLE_WORDS } from "@/lib/lab/experiments/words"
import { dayWords } from "@/lib/lab/results/words"
import type { LabVersionWhole } from "@/lib/lab/strategies/load"

type Beside = LabVersionWhole["experiments"][number]

/** "Published Dec 30, 2026, withdrawn Jan 2, 2027". Empty while the store does not say. */
const daysOf = ({
  published,
  withdrawn,
}: Pick<LabVersionWhole, "published" | "withdrawn">): string =>
  [
    published && `Published ${dayWords(published)}`,
    withdrawn && `withdrawn ${dayWords(withdrawn)}`,
  ]
    .filter(Boolean)
    .join(", ")

export function VersionDays({ version }: { version: LabVersionWhole }) {
  const words = daysOf(version)
  return words === "" ? null : (
    <p className="text-ui text-muted-foreground tabular-nums">{words}</p>
  )
}

/** Each part of the rule that is another than in the version before. */
export function VersionChanges({
  version: { changes, n },
}: {
  version: LabVersionWhole
}) {
  if (changes.length === 0) return null
  return (
    <section>
      <h4 className="text-ui font-medium tabular-nums">
        New since version {n - 1}
      </h4>
      <dl className="mt-1 grid max-w-[85ch] gap-x-4 gap-y-1 text-ui sm:grid-cols-[6.5rem_minmax(0,1fr)]">
        {changes.map(({ part, from, to }) => (
          <React.Fragment key={part}>
            <dt className="text-muted-foreground">{part}</dt>
            <dd className="break-words tabular-nums">
              {to || "No longer part of the rule"}
              <span className="block text-muted-foreground">
                Before: {from || "nothing"}
              </span>
            </dd>
          </React.Fragment>
        ))}
      </dl>
    </section>
  )
}

const roleWords = (role: ExperimentStrategyRole | undefined): string | null =>
  role === undefined ? null : ROLE_WORDS[role]

function ExperimentLine({ one }: { one: Beside }) {
  const { id, title, status, role, verdict, result } = one
  return (
    <li className="grid gap-0.5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Link
          href={experimentPath(id, false)}
          className="min-w-0 rounded-md break-words underline underline-offset-4 touch-target"
        >
          {title ?? id}
        </Link>
        {status !== undefined && (
          <ExperimentState status={status} verdict={verdict ?? null} />
        )}
      </div>
      <p className="break-words text-muted-foreground tabular-nums">
        {[roleWords(role), result].filter(Boolean).join(". ")}
      </p>
    </li>
  )
}

export function VersionExperiments({
  version: { experiments },
}: {
  version: LabVersionWhole
}) {
  if (experiments.length === 0) return null
  return (
    <section>
      <h4 className="text-ui font-medium">Experiments</h4>
      <ul className="mt-1 grid max-w-[85ch] gap-2 text-ui">
        {experiments.map((one, index) => (
          <ExperimentLine key={`${one.id} ${index}`} one={one} />
        ))}
      </ul>
    </section>
  )
}
