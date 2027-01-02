/**
 * Lines of the cash that no list of Kalshi has, such as interest, entered by hand or read from
 * a file. They stand beside Kalshi's own lines and say that somebody entered them. Safe in the browser.
 *
 * The id is made of what the line says, so the same file read twice adds nothing.
 */
import { newYorkDayStart } from "@ktrader/core"
import { isDay } from "@ktrader/core/records/period"
import type { LedgerTransfer } from "@ktrader/core/records/statement-cash"

export const ENTRY_KINDS = [
  "interest",
  "credit",
  "deposit",
  "withdrawal",
  "move_in",
  "move_out",
] as const
export type EntryKind = (typeof ENTRY_KINDS)[number]

export const ENTRY_WORDS: Record<EntryKind, string> = {
  interest: "Interest",
  credit: "Credit or reward",
  deposit: "Deposit",
  withdrawal: "Withdrawal",
  move_in: "Moved into the account",
  move_out: "Moved out of the account",
}

export interface Entry {
  /** A day of New York, as "2026-12-30". */
  day: string
  kind: EntryKind
  /** In dollars, above zero, with up to six decimals: "12.50". */
  amount: string
  note: string
}

export const MOST_ENTRIES = 500
const NOON_MS = 12 * 3_600_000
/** A million dollars, far more than any line here. */
const MOST_DOLLARS = 1_000_000
const LONGEST_NOTE = 120

/** "$1,250.5" in millionths of a dollar. Null for anything that is no amount above zero. */
function microsOf(amount: string): number | null {
  const plain = amount.trim().replace(/^\$/, "").replaceAll(",", "")
  const match = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(plain)
  if (!match) return null
  const micros =
    Number(match[1]) * 1_000_000 + Number((match[2] ?? "").padEnd(6, "0"))
  return micros > 0 && micros <= MOST_DOLLARS * 1_000_000 ? micros : null
}

/**
 * @param seen How often a line with these words came before in the same file: two equal lines
 *   of one file are two payments.
 */
export function transferOfEntry(
  { day, kind, amount, note }: Entry,
  today: string,
  seen = 0
): LedgerTransfer | { problem: string } {
  if (!isDay(day))
    return {
      problem: `There is no day ${day.slice(0, 20)}. Write it as 2026-12-30.`,
    }
  if (day > today) return { problem: `${day} has not begun yet.` }
  const micros = microsOf(amount)
  if (micros === null)
    return {
      problem: `${amount.slice(0, 20) || "Nothing"} is no amount. Write dollars above zero, as 12.50.`,
    }
  const said = note.trim().replace(/\s+/g, " ").slice(0, LONGEST_NOTE)
  const isMove = kind === "move_in" || kind === "move_out"
  return {
    id: `entered:${day}:${kind}:${micros}:${said}${seen === 0 ? "" : `:${seen + 1}`}`,
    kind: isMove ? "move" : kind,
    ts: newYorkDayStart(Date.parse(`${day}T17:00:00Z`)) + NOON_MS,
    ...{ amount: micros, fee: 0, state: "done", source: "entered" },
    method: said === "" ? "Entered by hand" : said,
    ...(isMove && { way: kind === "move_in" ? "in" : "out" }),
  }
}

/** The cells of one line of a file with commas, where a cell can stand in quotes. */
function cellsOf(line: string): string[] {
  const cells: string[] = []
  let cell = ""
  let isQuoted = false
  for (let at = 0; at < line.length; at += 1) {
    const sign = line[at]
    if (sign === '"' && isQuoted && line[at + 1] === '"') {
      cell += '"'
      at += 1
    } else if (sign === '"') isQuoted = !isQuoted
    else if (sign === "," && !isQuoted) {
      cells.push(cell.trim())
      cell = ""
    } else cell += sign
  }
  return [...cells, cell.trim()]
}

const HEADS = ["day", "kind", "amount", "note"] as const

/** The entries of a file whose first line is "day,kind,amount,note". One wrong line, and nothing of it is taken. */
export function entriesOfFile(
  file: string
): { entries: Entry[] } | { problem: string } {
  const lines = file
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
  const heads = cellsOf(lines[0] ?? "").map((head) => head.toLowerCase())
  const places = HEADS.map((head) => heads.indexOf(head))
  if (places.slice(0, 3).includes(-1))
    return {
      problem:
        "The first line has to name the columns: day,kind,amount,note. The note can be missing.",
    }
  if (lines.length - 1 > MOST_ENTRIES)
    return {
      problem: `The file has more than ${MOST_ENTRIES} lines. Split it.`,
    }
  const entries: Entry[] = []
  for (const [at, line] of lines.slice(1).entries()) {
    const cells = cellsOf(line)
    const [day = "", kind = "", amount = "", note = ""] = places.map(
      (place) => cells[place] ?? ""
    )
    const known = ENTRY_KINDS.find(
      (one) => one === kind.toLowerCase().replaceAll(" ", "_")
    )
    if (!known)
      return {
        problem: `Line ${at + 2}: ${kind.slice(0, 20) || "nothing"} is no kind. Write one of ${ENTRY_KINDS.join(", ")}.`,
      }
    entries.push({ day, kind: known, amount, note })
  }
  return { entries }
}

/** The lines of these entries, or what is wrong with the first that has something wrong. */
export function transfersOf(
  entries: readonly Entry[],
  today: string
): { transfers: LedgerTransfer[] } | { problem: string } {
  const seen = new Map<string, number>()
  const transfers: LedgerTransfer[] = []
  for (const [at, entry] of entries.entries()) {
    const first = transferOfEntry(entry, today)
    if ("problem" in first)
      return {
        problem:
          entries.length === 1
            ? first.problem
            : `Entry ${at + 1}: ${first.problem}`,
      }
    const before = seen.get(first.id) ?? 0
    seen.set(first.id, before + 1)
    const transfer =
      before === 0 ? first : transferOfEntry(entry, today, before)
    if (!("problem" in transfer)) transfers.push(transfer)
  }
  return { transfers }
}
