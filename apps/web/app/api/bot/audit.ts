/**
 * The list of commands: who told the bot what, when, and what came of it.
 *
 * A command is written down before it is carried out, and its outcome is added
 * afterwards. So a command that is in the bot's commands is always in this
 * list, also when the answer got lost on the way. A line without an outcome
 * says exactly that: it may or may not have been carried out.
 *
 * The list is kept in file storage next to the commands themselves, one
 * document for every month: `commands/<year>-<month>.json` in the folder of the
 * bot, so the bot with real money has a list of its own. Every change is a
 * compare-and-swap, and nothing is ever removed. A document that cannot be read
 * is never taken for an empty one: that would lose what it holds.
 */
import { setTimeout as sleep } from "node:timers/promises"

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

const isFile = shape<CommandFile>({
  entries: listOf(
    shape<CommandEntry>({
      id: isId,
      ts: isMoment,
      userId: isId,
      command: isCommand,
      outcome: orNull(isOutcome),
    })
  ),
})

const folderOf = (owner: BotOwner): string => `${botFolder(owner)}commands/`

/** The UTC month of a moment, as "2026-12". */
const monthOf = (ts: number): string => new Date(ts).toISOString().slice(0, 7)

/** The document that holds the commands given in the month of `ts`. */
export const commandsName = (owner: BotOwner, ts: number): string =>
  `${folderOf(owner)}${monthOf(ts)}.json`

const fileOf = (name: string): JsonDocument<CommandFile> =>
  jsonDocument(name, (saved) => (isFile(saved) ? saved : null))

const ATTEMPTS = 20

/**
 * Loads, changes and saves one month until nobody else came in between.
 * `next` can run more than once, also on its own result when an answer got
 * lost on the way, so it has to be safe to repeat. It returns the file it was
 * given to leave it as it is.
 */
async function change(
  store: DocumentStore,
  name: string,
  next: (file: CommandFile) => CommandFile
): Promise<"saved" | "damaged"> {
  const document = fileOf(name)
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const { value, etag } = await document.load(store)
    if (value === null && etag !== null) return "damaged"
    const file = value ?? { entries: [] }
    const changed = next(file)
    if (changed === file) return "saved"
    if ((await document.replace(store, changed, etag)) !== null) return "saved"
    await sleep(Math.random() * 20 * attempt)
  }
  throw new Error("The list of commands kept changing while a line was added.")
}

/** Writes a command down before it is carried out. `damaged` when the month's document cannot be read: nothing is written then. */
export const recordCommand = (
  store: DocumentStore,
  owner: BotOwner,
  entry: CommandEntry
): Promise<"saved" | "damaged"> =>
  change(store, commandsName(owner, entry.ts), (file) =>
    // After a lost answer this very line can be there already.
    file.entries.some(({ id }) => id === entry.id)
      ? file
      : { entries: [...file.entries, entry] }
  )

/** Adds what came of a command. The first word stands: a second one changes nothing. */
export const recordOutcome = (
  store: DocumentStore,
  owner: BotOwner,
  entry: Pick<CommandEntry, "id" | "ts">,
  outcome: CommandOutcome
): Promise<"saved" | "damaged"> =>
  change(store, commandsName(owner, entry.ts), (file) => {
    const found = file.entries.find(({ id }) => id === entry.id)
    if (!found || found.outcome !== null) return file
    return {
      entries: file.entries.map((one) =>
        one === found ? { ...one, outcome } : one
      ),
    }
  })

/**
 * The newest commands, newest first, `most` at the most. Reads the newest
 * month, and older ones only while there is room left. Rejects when file
 * storage does not answer.
 */
export async function readCommands(
  store: DocumentStore,
  owner: BotOwner,
  most: number
): Promise<Exclude<CommandList, { state: "unreachable" }>> {
  const folder = folderOf(owner)
  const names: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(folder, next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
  } while (next !== null)
  const months = names
    .filter((name) => /^\d{4}-\d{2}\.json$/.test(name.slice(folder.length)))
    .sort()
    .reverse()
  const entries: CommandEntry[] = []
  for (const name of months) {
    if (entries.length >= most) break
    const { value, etag } = await fileOf(name).load(store)
    if (value === null && etag !== null) return { state: "damaged", name }
    entries.push(...[...(value?.entries ?? [])].reverse())
  }
  return { state: "ready", entries: entries.slice(0, most) }
}
