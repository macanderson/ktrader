import type { BooksDay } from "@ktrader/core/records/books-check"
import { isCashOff } from "@ktrader/core/records/books-check"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react"

import type { BooksReading } from "@/app/bot/api"
import {
  agreementWords,
  amountWords,
  bookDay,
  cashWords,
  dayWords,
  KIND_WORDS,
  orderWords,
  whereWords,
} from "@/app/bot/books-words"
import type { BotSide } from "@/app/bot/side"
import { momentWords } from "@/app/bot/words"
import { DataTable } from "@/components/data-table"

const ABOUT: Record<BotSide, string> = {
  real: "What ktrader booked and what each run made, beside the account at Kalshi. All bots with real money share it, so a day is about all of them. It is compared a few hours after it ends.",
  paper:
    "The results in the trade record and what each run made, beside the results that Kalshi published. A day is about all paper bots. It is compared a few hours after it ends.",
}

/** A sign and words, so that nothing hangs on the colour. */
function Verdict({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  const Icon = ok ? CircleCheckIcon : CircleAlertIcon
  return (
    <span className="flex items-start gap-2">
      <Icon
        aria-hidden
        className={`mt-0.5 size-4 shrink-0 ${ok ? "text-up" : "text-down"}`}
      />
      <span>{children}</span>
    </span>
  )
}

/** When the books were last compared with Kalshi's, and what was found on each day. */
export function BooksPanel({
  books,
  side,
  failed,
}: {
  /** Null or left out until it has been read. */
  books: BooksReading | null | undefined
  side: BotSide
  /** Why it could not be read. */
  failed: string | null
}) {
  return (
    <Panel title="Checked against Kalshi" explain={ABOUT[side]}>
      {books?.state === "ready" ? (
        <Found books={books} side={side} />
      ) : books?.state === "unreachable" || failed !== null ? (
        <EmptyState
          size="small"
          title="The check could not be read"
          description={failed ?? "Load the page again in a moment."}
        />
      ) : (
        <div role="status" aria-label="Loading the check against Kalshi">
          <Skeleton className="h-40 rounded-xl" />
        </div>
      )}
    </Panel>
  )
}

function Found({
  books: { days, cash, problem, agreement },
  side,
}: {
  books: Extract<BooksReading, { state: "ready" }>
  side: BotSide
}) {
  const [newest] = days
  const differ = days.filter(({ differences }) => differences.length > 0)
  if (!newest && !cash && problem === null)
    return (
      <EmptyState
        size="small"
        title="Nothing compared yet"
        description="The first day is compared a few hours after it ends, once this bot has traded."
      />
    )
  return (
    <div className="grid gap-5 rounded-xl border bg-card p-5 md:p-7">
      {problem !== null && (
        <p className="max-w-[80ch]">
          <Verdict ok={false}>
            The last try could not compare anything. {problem}
          </Verdict>
        </p>
      )}
      {newest && (
        <div className="grid max-w-[80ch] gap-1">
          <p className="font-medium">{agreementWords(agreement, side)}</p>
          <p className="text-ui text-muted-foreground tabular-nums">
            Last compared {momentWords(newest.comparedTs)}
          </p>
        </div>
      )}
      {cash && (
        <p className="max-w-[80ch] tabular-nums">
          <Verdict ok={!isCashOff(cash)}>{cashWords(cash)}</Verdict>
        </p>
      )}
      {differ.length > 0 && <Differences days={differ} />}
      {newest && (
        <div className="max-h-72 overflow-y-auto">
          <DataTable
            caption="Days that were compared, newest first"
            rows={days}
            keyOf={({ day }) => day}
            columns={[
              {
                head: "Day",
                cell: ({ day }) => (
                  <span className="whitespace-nowrap tabular-nums">
                    {bookDay(day)}
                  </span>
                ),
              },
              {
                head: "Found",
                cell: (day) => (
                  <Verdict ok={day.differences.length === 0}>
                    {dayWords(day)}
                  </Verdict>
                ),
              },
              ...(side === "real"
                ? [
                    {
                      head: "Orders",
                      numeric: true,
                      cell: ({ orders }: BooksDay) =>
                        orders.toLocaleString("en-US"),
                    },
                  ]
                : []),
              {
                head: "Markets",
                numeric: true,
                cell: ({ markets }) => markets.toLocaleString("en-US"),
              },
              {
                head: "Runs",
                numeric: true,
                cell: ({ runs }) => runs.toLocaleString("en-US"),
              },
            ]}
          />
        </div>
      )}
    </div>
  )
}

function Differences({ days }: { days: readonly BooksDay[] }) {
  const rows = days.flatMap(({ day, differences }) =>
    differences.map((one, index) => ({ ...one, day, key: `${day} ${index}` }))
  )
  return (
    <div className="max-h-96 overflow-y-auto">
      <DataTable
        caption="What differs, newest day first"
        rows={rows}
        keyOf={({ key }) => key}
        columns={[
          {
            head: "Where",
            cell: (row) => (
              <>
                <span className="block font-medium">{whereWords(row)}</span>
                <span className="block text-xs break-all text-muted-foreground tabular-nums">
                  {[bookDay(row.day), orderWords(row)]
                    .filter((part) => part !== null)
                    .join(". ")}
                </span>
              </>
            ),
          },
          { head: "What", cell: ({ kind }) => KIND_WORDS[kind] },
          {
            head: "ktrader",
            numeric: true,
            cell: ({ kind, booked }) => amountWords(kind, booked),
          },
          {
            head: "Kalshi",
            numeric: true,
            cell: ({ kind, kalshi }) => amountWords(kind, kalshi),
          },
        ]}
      />
    </div>
  )
}
