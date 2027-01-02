import type { BotStatusDetails } from "@ktrader/core"
import { SPEED_KEYS } from "@ktrader/core/records/speed"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"

import {
  clockWords,
  saveWords,
  secondsWords,
  speedName,
  speedWords,
} from "@/app/bot/speed-words"
import { DataTable } from "@/components/data-table"

/** How late the bot's numbers were when it decided, and how long its orders took. A step that nobody measured has no row. */
export function SpeedPanel({
  speed,
  counts,
  clockGapMs,
}: {
  /** Undefined from a bot that has not measured anything yet. */
  speed: BotStatusDetails["speed"]
  /** What came of its orders. Undefined from a bot that does not count yet. */
  counts: BotStatusDetails["counts"]
  /** Undefined while the clock of the bot's computer is right. */
  clockGapMs: BotStatusDetails["clockGapMs"]
}) {
  const troubles = [clockWords(clockGapMs), saveWords(speed, counts)].filter(
    (words) => words !== null
  )
  const rows = SPEED_KEYS.flatMap((key) => {
    const measured = speed?.day[key]
    return measured ? [{ key, ...speedName(key), ...measured }] : []
  })
  return (
    <Panel
      title="How fast it is"
      explain="How old the numbers were when the bot decided, and how long its orders took, over the last 24 hours."
    >
      {troubles.map((words) => (
        <p key={words} className="mb-4 max-w-[80ch] text-ui">
          {words}
        </p>
      ))}
      {speed === undefined || rows.length === 0 ? (
        <EmptyState
          size="small"
          title="Nothing measured yet"
          description="The first numbers come with the next look of a bot that runs the newest version."
        />
      ) : (
        <div className="grid gap-5 rounded-xl border bg-card p-5 md:p-7">
          <p className="max-w-[80ch] font-medium">{speedWords(speed)}</p>
          <DataTable
            caption="How fast the bot is"
            rows={rows}
            keyOf={({ key }) => key}
            columns={[
              {
                head: "What",
                cell: ({ name, what }) => (
                  <>
                    {name}
                    <span className="block text-soft">{what}</span>
                  </>
                ),
              },
              {
                head: "Middle",
                numeric: true,
                cell: ({ middleMs }) => secondsWords(middleMs),
              },
              {
                head: "Slowest tenth",
                numeric: true,
                cell: ({ slowMs }) => `${secondsWords(slowMs)} or more`,
              },
              {
                head: "Times measured",
                numeric: true,
                wideOnly: true,
                cell: ({ count }) => count.toLocaleString("en-US"),
              },
            ]}
          />
        </div>
      )}
    </Panel>
  )
}
