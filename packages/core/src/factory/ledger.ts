/**
 * The ledger of the factory: ideas, what was tested, what came of it, and the tickets of its loop (`loop.ts`).
 * Rows are only ever added. A thing keeps its `id`, and each change of it is one more row with the next `rev`.
 * What it is now is its newest row.
 *
 * In this order: what each kind holds (`Bodies`), how a line of the judge comes in (`rowOfLine`), and the links between
 * rows. `ledger-check.ts` says what a row may hold, `ledger-chain.ts` chains the rows by hashes, and
 * `@ktrader/db/factory-ledger` stores them.
 *
 * Trades, misses and runs are never copied in here. A link names them by address (`ADDRESS`), and whatever then counts
 * the signal log goes through `withoutRuns` of `packages/db/src/deleted-runs.ts`.
 */
import type {
  ForwardLine,
  FreezeLine,
  JudgeLine,
  ReadingLine,
  RefusedLine,
  StartedLine,
  WitnessLine,
} from "./book"
import type { PlantCheck } from "./planted-batch"

/** What ends a sleep: a moment, or another row that gets to a state after this one fell asleep. */
export type Wake = { at: number } | { row: string; state: string }

/** Why something rests. Nothing is dead for good: `wake` null waits for somebody who knows more. */
export interface Sleep {
  why: string
  wake: Wake | null
}

export interface IdeaBody {
  /** What the edge is, who pays for it and why they go on doing so. */
  mechanism: string
  payer: string
  /** What it leaves in the data, and what has to be seen there. */
  footprint: string
  prediction: string
  /** The cheapest test that can end it, and the result that does. */
  killTest: string
  killIf: string
  data: readonly string[]
  /** What it opens when it holds: other contracts, other ideas. */
  opens: string
  /** Cents for a contract after fees, by its author's guess. */
  paysCents: number
  tradesADay: number
  /** The author's word. The loop goes by the record of its engine and kind of payer instead (`chanceOf`). */
  chance: number
  testDays: number
  /** `payer | footprint | contract | holding time`: the same for every form of one idea, as `FreezeLine.key`. */
  key: string
  /** What came up with it, such as "papers@1": its record decides how soon its next idea is tested. */
  engine: string
  sleep: Sleep | null
}

export interface ScanBody {
  commit: string
  seed: number
  rulesTried: number
  bar: number
  familiesKept: readonly string[]
}

/** The check of one batch with fakes and plants in it. */
export interface PlantBody {
  /** The id of the row of its reading, or the month that it was made for. */
  batch: string
  /** Which items were fakes and plants: `sealNumbers` of `@ktrader/live/factory/numbers-seal`, never in the clear. */
  key: SealedKey
  /** Null until every word is in. */
  check: PlantCheck | null
}

/** As `Sealed` there. Only the private key opens it, and that lies where neither authors nor engines read. */
export interface SealedKey {
  sealed: 1
  key: string
  iv: string
  tag: string
  body: string
}

export interface LessonBody {
  text: string
  /** Ids of the rows that it comes from. */
  from: readonly string[]
}

export const TICKET_JOBS = ["repair", "judge", "test", "ideas"] as const
/** What a worker is asked to do. They are picked in this order. */
export type TicketJob = (typeof TICKET_JOBS)[number]

export interface TicketBody {
  job: TicketJob
  /** The id of the row that it is about: an idea, a ticket that failed, a reading. Or a candidate or a month. */
  about: string | null
  /** What has to be done, for a worker that knows nothing else. */
  task: string
  /** Somebody has started on it, so part of the work may be there. */
  hasBegun: boolean
  /** In a row. A ticket that is done starts again from none. */
  failures: number
  /** What went wrong last. */
  error: string | null
  lease: { holder: string; until: number } | null
  sleep: Sleep | null
  /** Ids of the rows that came out of it. */
  made: readonly string[]
}

export interface Bodies {
  idea: IdeaBody
  freeze: FreezeLine
  reading: StartedLine | ReadingLine | RefusedLine
  verdict: ForwardLine | WitnessLine
  scan: ScanBody
  plant: PlantBody
  lesson: LessonBody
  ticket: TicketBody
}
export type LedgerKind = keyof Bodies

export const LEDGER_STATES = {
  idea: ["new", "testing", "frozen", "probation", "proven", "asleep", "dead"],
  freeze: ["frozen"],
  /** "in doubt": of a reading that counts no more (`Doubt`). The loop has it read again. */
  reading: ["started", "counts", "in doubt", "refused"],
  verdict: ["said"],
  scan: ["done"],
  plant: ["sealed", "checked"],
  lesson: ["holds", "withdrawn"],
  ticket: ["waiting", "leased", "asleep", "done", "dropped"],
} as const satisfies Record<LedgerKind, readonly string[]>
export type StateOf<Kind extends LedgerKind> =
  (typeof LEDGER_STATES)[Kind][number]
export const LEDGER_KINDS = Object.keys(LEDGER_STATES) as LedgerKind[]

/** What somebody wants to add. Its place, its time and its hashes are given to it. */
export type Draft = {
  [Kind in LedgerKind]: {
    id: string
    /** 1 for a new thing. Another number than the next one is refused: somebody else changed it meanwhile. */
    rev: number
    kind: Kind
    state: StateOf<Kind>
    body: Bodies[Kind]
    /** Who did it: a worker, an agent, or `LOOP`. */
    by: string
    /** What it cost, in millionths of a dollar. 0 when nothing was spent. Null when nobody said: never write 0 then. */
    cost: number | null
    /** Tokens of a model. Null in the same way. */
    usage: number | null
  }
}[LedgerKind]

export type LedgerRow = Draft & {
  /** Counts from 1, without a gap. */
  place: number
  ts: number
  prevHash: string
  hash: string
}
export type RowOf<Kind extends LedgerKind> = Extract<LedgerRow, { kind: Kind }>

export const isKind = <Kind extends LedgerKind>(
  row: LedgerRow,
  kind: Kind
): row is RowOf<Kind> => row.kind === kind

/** The state that a line of the judge has when it comes in. A reading gets another one from the loop. */
export const stateOfLine = ({ kind }: JudgeLine): string =>
  ({
    freeze: "frozen",
    started: "started",
    reading: "counts",
    refused: "refused",
    forward: "said",
    witness: "said",
  })[kind]

/** How a line of the judge stands in this ledger. The same line gets the same id, so it comes in once. */
export function rowOfLine(body: JudgeLine, by: string): Draft {
  const of =
    body.kind === "freeze" || body.kind === "refused" ? `:${body.id}` : ""
  return {
    id: `${body.kind}:${body.at.toString()}${of}`,
    rev: 1,
    kind:
      body.kind === "freeze"
        ? "freeze"
        : body.kind === "forward" || body.kind === "witness"
          ? "verdict"
          : "reading",
    state: stateOfLine(body),
    body,
    ...{ by, cost: 0, usage: 0 },
  } as Draft
}

/** The lines of the judge in rows, each once and the oldest first, for `bookOf` and `readingsDue`. */
export const linesIn = (rows: readonly LedgerRow[]): JudgeLine[] =>
  [
    ...new Map(
      rows.flatMap((row) =>
        row.kind === "freeze" ||
        row.kind === "reading" ||
        row.kind === "verdict"
          ? [[row.id, row.body] as const]
          : []
      )
    ).values(),
  ].sort((a, b) => a.at - b.at)

/* Links */

export const LINK_WORDS = [
  "came_from",
  "tested_by",
  "killed_by",
  "rests_on",
  "same_trades",
] as const

/** Read it as a sentence: `from` came from `to`. Code writes links, never a model. */
export interface Link {
  from: string
  to: string
  how: (typeof LINK_WORDS)[number]
}

/** What lies outside the ledger: `run:<run>:<order>`, `capture:<day>:<series>:<ts>`, `tape:<source>:<market>:<ts_ns>:<seq>`. */
export const ADDRESS =
  /^(?:run:[^\s:]+:[^\s:]+|capture:\d{4}-\d{2}-\d{2}:[^\s:]+:\d+|tape:[^\s:]+:[^\s:]+:\d+:\d+)$/
