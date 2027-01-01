/**
 * The list of commands: who told the bot what, when, and what came of it.
 *
 * A command is written down before it is carried out, and its outcome is added
 * afterwards. So a command that is in the bot's commands is always in this
 * list, also when the answer got lost on the way. A line without an outcome
 * says exactly that: it may or may not have been carried out.
 *
 * The list is a record that only grows (`server/record/record.ts`), one for every bot in the
 * bot's own folder: a command is a line, and its outcome is another one.
 *
 * Until January 2027 a month of commands was one document that each command wrote again,
 * `commands/<year>-<month>.json`. Those are read as they are and never written any more.
 */
import { isSubaccount } from "@ktrader/core"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { botFolder, jsonDocument } from "@ktrader/db"
import { isLimits, isMoney } from "@ktrader/db/bot"
import { isCommit, isStrategyPicks } from "@ktrader/db/bot-release"
import {
  type Check,
  isId,
  isInteger,
  isMoment,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"

import type {
  CommandEntry,
  CommandList,
  CommandOutcome,
  PastCommand,
} from "../../bot/api"
import { isSetLegs } from "../../bot/plan-set"
import type { BotOwner } from "../../bot/side"
import { isGivenBy } from "../../../server/record/giver"
import {
  append,
  type Line,
  newestLines,
  noteHead,
  type Written,
} from "../../../server/record/record"
import { newestEntries } from "./newest-entries"

interface CommandFile {
  /** Oldest first. */
  entries: CommandEntry[]
}

const isCommand: Check<PastCommand> = (value): value is PastCommand => {
  if (typeof value !== "object" || value === null) return false
  const command = value as Readonly<Record<string, unknown>>
  switch (command.kind) {
    case "arm":
      return command.forMs === null || isInteger(command.forMs)
    case "disarm":
      return true
    case "assign":
      return isText(command.strategy)
    case "start_over":
      return command.legs === undefined
        ? isText(command.strategy)
        : isSetLegs(command.legs)
    case "assign_set":
      return isSetLegs(command.legs)
    case "stop":
      // An older line does not say whether the bot was told to sell.
      return command.sells === undefined || typeof command.sells === "boolean"
    case "limits":
      // As loose as the bot's own check: a line stays readable when the page's bounds change.
      return isLimits(command.limits)
    case "money":
      return (
        typeof command.money === "object" &&
        isMoney({ ...command.money, openedTs: 0 }) &&
        isLimits(command.limits) &&
        typeof command.newAccount === "boolean"
      )
    case "paper_run":
      return typeof command.starts === "boolean"
    // No longer given, and still in older lists.
    case "size":
      return isInteger(command.contracts)
    case "kalshi_account":
      return isSubaccount(command.subaccount)
    case "clear":
      return isId(command.clientId)
    case "move":
      return isCommit(command.commit) && isStrategyPicks(command.strategies)
    default:
      return false
  }
}

const isDone = shape<Extract<CommandOutcome, { kind: "done" }>>({
  kind: oneOf({ done: true }),
  ts: isMoment,
  revision: isInteger,
})
const isRefused = shape<Extract<CommandOutcome, { kind: "refused" }>>({
  kind: oneOf({ refused: true }),
  ts: isMoment,
  problem: isText,
})
const isFailed = shape<Extract<CommandOutcome, { kind: "failed" }>>({
  kind: oneOf({ failed: true }),
  ts: isMoment,
})
const isOutcome: Check<CommandOutcome> = (value): value is CommandOutcome =>
  isDone(value) || isRefused(value) || isFailed(value)

const isEntry = shape<CommandEntry>({
  id: isId,
  ts: isMoment,
  userId: isId,
  by: orMissing(isId),
  caller: orMissing(isGivenBy),
  command: isCommand,
  outcome: orNull(isOutcome),
})
const isFile = shape<CommandFile>({ entries: listOf(isEntry) })

/** The documents of a month from before the record. */
const monthsOf = (owner: BotOwner): string => `${botFolder(owner)}commands/`
const monthOf = (name: string): JsonDocument<CommandFile> =>
  jsonDocument(name, (saved) => (isFile(saved) ? saved : null))

/** Where the record of a bot's commands is. */
export const commandRecord = (owner: BotOwner): string =>
  `${botFolder(owner)}command-record/`

/** Writes a command down before it is carried out. `damaged` when the end of the record cannot be read: nothing is written then. */
export const recordCommand = (
  store: DocumentStore,
  owner: BotOwner,
  { outcome: _, ...entry }: CommandEntry
): Promise<Written> =>
  append(store, commandRecord(owner), { kind: "command", ...entry })

/** Adds what came of a command. The first word stands: a second one changes nothing. */
export async function recordOutcome(
  store: DocumentStore,
  owner: BotOwner,
  { id }: Pick<CommandEntry, "id">,
  outcome: CommandOutcome
): Promise<Written> {
  const folder = commandRecord(owner)
  const written = await append(store, folder, {
    kind: "outcome",
    id,
    ts: outcome.ts,
    outcome,
  })
  await noteHead(store, folder)
  return written
}

/** The commands among these lines, newest first. Null when one of them cannot be read. */
function entriesOf(lines: readonly Line[]): CommandEntry[] | null {
  const outcomes = new Map<string, unknown>()
  const entries: CommandEntry[] = []
  for (const { kind, id, seq: _, prev: __, ...line } of lines) {
    // Newest first, so what was said first comes last and stands.
    if (kind === "outcome") outcomes.set(id, line.outcome)
    if (kind !== "command") continue
    const entry: unknown = { id, ...line, outcome: outcomes.get(id) ?? null }
    if (!isEntry(entry)) return null
    entries.push(entry)
  }
  return entries
}

/** The newest commands, newest first, `most` at the most. Rejects when file storage does not answer. */
export async function readCommands(
  store: DocumentStore,
  owner: BotOwner,
  most: number
): Promise<Exclude<CommandList, { state: "unreachable" }>> {
  const folder = commandRecord(owner)
  const [record, before] = await Promise.all([
    newestLines(
      store,
      folder,
      (lines) => lines.filter(({ kind }) => kind === "command").length >= most
    ),
    newestEntries(store, monthsOf(owner), monthOf, most),
  ])
  if (record.state === "damaged") return record
  if (before.state === "damaged") return before
  const entries = entriesOf(record.lines)
  if (entries === null) return { state: "damaged", name: folder }
  // While a new version of the web app takes over, both can be written to for a moment.
  return {
    state: "ready",
    entries: [...entries, ...before.entries]
      .sort((a, b) => b.ts - a.ts)
      .slice(0, most),
  }
}
