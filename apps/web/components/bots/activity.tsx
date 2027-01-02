"use client"

import type { Activity } from "@ktrader/core/records/activity"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { contracts as contractsWord } from "@ktrader/ui/lib/format"

import { ACTIVITY_WORDS } from "@/app/bots/compare"

export const ACTIVITIES = Object.keys(ACTIVITY_WORDS) as (keyof Activity)[]

/** One of the four numbers. Null when the bot did not count it. */
export const activityValue = (
  did: Activity,
  name: keyof Activity
): string | null =>
  name === "contracts"
    ? contractsWord(did.contracts)
    : (did[name]?.toLocaleString("en-US") ?? null)

/** What the bot did in a run, in four numbers of which none can be taken for another. */
export const ActivityPanel = ({ did }: { did: Activity }) => (
  <Panel
    title="What the bot did"
    explain="The bot checks the price every minute and buys only when the edge is large enough. So it checks thousands of minutes for a few orders, and that is how it should be."
  >
    <div className="rounded-xl border bg-card p-4 md:p-6">
      <StatRow className="grid-cols-2 sm:grid-cols-4">
        {ACTIVITIES.map((name) => (
          <StatTile
            key={name}
            {...ACTIVITY_WORDS[name]}
            value={activityValue(did, name)}
          />
        ))}
      </StatRow>
    </div>
  </Panel>
)
