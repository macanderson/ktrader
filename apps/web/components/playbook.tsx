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
  const nameOf = ({ ruleId }: Pick<Standing, "ruleId">) =>
    rules.find(({ id }) => id === ruleId)?.name ?? ruleId
  const { ruleId, share, standings } = choice
  return (
    <div className="grid gap-5">
      <p className="text-soft">
        {ruleId === null
          ? "It picked none for the last window, because no rule had earned enough trust."
          : `Its last pick is ${nameOf({ ruleId })}, at ${percent(share)} of its full size.`}
      </p>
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
                  {nameOf(standing)}
                  {standing.ruleId === ruleId && <Badge>Picked</Badge>}
                </span>
                <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                  {standing.results.toLocaleString("en-US")}{" "}
                  {standing.results === 1 ? "window" : "windows"} so far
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
    </div>
  )
}
