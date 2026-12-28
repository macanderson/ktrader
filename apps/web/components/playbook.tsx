import type { Choice, PlaybookRule, Standing } from "@ktrader/core"
import { Badge } from "@ktrader/ui/components/badge"
import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { odds, percent, signedCents } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

import { DataTable } from "@/components/data-table"

export interface PlaybookData {
  rules: readonly PlaybookRule[]
  /** The latest one. */
  choice: Choice
}

/** Every rule of the playbook with its outlook, and which one was picked last. */
export function Playbook({
  playbook: { rules, choice },
}: {
  playbook: PlaybookData
}) {
  const { ruleId, share, standings } = choice
  return (
    <div className="grid gap-5">
      <p className="text-soft">
        {ruleId === null
          ? "It picked none for the last window, because no rule had earned enough trust."
          : `Its last pick is ${nameOf(rules, ruleId)}, at ${percent(share)} of its full size.`}
      </p>
      <Standings rules={rules} standings={standings} pickedId={ruleId} />
    </div>
  )
}

type RuleName = Pick<PlaybookRule, "id" | "name">

const nameOf = (rules: readonly RuleName[], ruleId: string): string =>
  rules.find(({ id }) => id === ruleId)?.name ?? ruleId

/** How each rule did on paper: its windows so far, what it is expected to make, and the trust in that. */
export function Standings({
  rules,
  standings,
  pickedId,
  period = "window",
}: {
  rules: readonly RuleName[]
  /** Best outlook first. */
  standings: readonly Standing[]
  /** The rule that was picked. Null when none was. */
  pickedId: string | null
  /** What one result covers. */
  period?: "window" | "hour"
}) {
  return (
    <DataTable
      caption="Rules of the playbook, best outlook first"
      rows={standings}
      keyOf={(standing) => standing.ruleId}
      columns={[
        {
          head: "Rule",
          cell: (standing) => (
            <>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {nameOf(rules, standing.ruleId)}
                {standing.ruleId === pickedId && <Badge>Picked</Badge>}
              </span>
              <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                {standing.results.toLocaleString("en-US")}{" "}
                {standing.results === 1 ? period : `${period}s`} so far
              </span>
            </>
          ),
        },
        {
          head: "Expected",
          numeric: true,
          cell: ({ edge }) => (
            <span
              className={cn("font-medium", DIRECTION_TEXT[directionOf(edge)])}
            >
              {signedCents(edge, 2)}
            </span>
          ),
        },
        { head: "Trust", numeric: true, cell: ({ chance }) => odds(chance) },
      ]}
    />
  )
}
