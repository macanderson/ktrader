/** The bot's journal in this process: where it is, what it says, and the last check before an order leaves. */
import { randomUUID } from "node:crypto"
import { isAbsolute } from "node:path"

import type { Order, OrderRequest } from "@ktrader/core"
import type {
  BotOwner,
  DocumentStore,
  JournalOptions,
  JournalStore,
} from "@ktrader/db"
import { botIdOf, journalFiles, journalStore } from "@ktrader/db"

import { ConfigError } from "./config"
import type { Env } from "./config"
import type { Log } from "./log"
import { reasonOf, sentence } from "./log"
import type { Venue } from "./trader"

const NOT_CONFIRMED =
  "The Blob store has not confirmed the bot's lease for long enough, so nothing new is sent."
const REPLACED =
  "Another process of the bot has started in the place of this one, so this one sends nothing."

/** Only a person can put these right, so the bot ends for good. A full or broken disk can come right by itself, and until then the journal does without it. */
const WRONG_FOLDER = new Set([
  "EACCES",
  "EEXIST",
  "ELOOP",
  "ENAMETOOLONG",
  "ENOTDIR",
  "EPERM",
])

/** The store with a journal in `BOT_JOURNAL_DIR`, or null when that is not set. Throws when the folder is none that the bot may write to. */
export async function openJournal(
  env: Env,
  options: Omit<JournalOptions, "folder" | "tell" | "tellDisk"> & {
    remote: DocumentStore
    log: Log
  }
): Promise<JournalStore | null> {
  const folder = env.BOT_JOURNAL_DIR?.trim() ?? ""
  if (folder === "") return null
  if (!isAbsolute(folder))
    throw new ConfigError(
      `BOT_JOURNAL_DIR is ${JSON.stringify(folder)}. Set it to the full path of a folder on this computer's own disk, or leave it out.`
    )
  const { log, files = journalFiles(folder), ...rest } = options
  try {
    const probe = `.probe-${randomUUID()}`
    await files.write(probe, "")
    await files.remove(probe)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ""
    if (WRONG_FOLDER.has(code))
      throw new ConfigError(
        `The bot cannot write to the folder in BOT_JOURNAL_DIR. ${sentence(reasonOf(error))} Let the bot's user write there, or leave the setting out.`
      )
  }
  return journalStore({
    ...rest,
    files,
    folder,
    tell: copyNews(log),
    tellDisk: diskNews(log),
  })
}

/** How the lines about one bot begin in the log of the process. A bot of the list has its id there, because this knows no names. */
const prefixOf = ({ side, botId }: BotOwner): string =>
  botId !== undefined ? `${botId}: ` : side === "real" ? "Real money: " : ""

/** Says when the books cannot be copied and when they are again, each time once. */
function copyNews(log: Log): (owner: BotOwner, problem: string | null) => void {
  const failing = new Set<string>()
  return (owner, problem) => {
    const who = prefixOf(owner)
    const key = botIdOf(owner)
    if (problem === null) {
      if (failing.delete(key))
        log("info", `${who}The books are copied to the Blob store again.`, {
          event: "books_copied",
        })
      return
    }
    if (failing.has(key)) return
    failing.add(key)
    log(
      "warn",
      `${who}The books are safe on this computer and could not be copied to the Blob store. The bot tries again. ${sentence(problem)}`,
      { event: "books_not_copied" }
    )
  }
}

/** Says when the journal cannot be written to this computer's disk and when it can again, each time once. */
function diskNews(log: Log): (owner: BotOwner, problem: string | null) => void {
  const failing = new Set<string>()
  return (owner, problem) => {
    const who = prefixOf(owner)
    const key = botIdOf(owner)
    if (problem === null) {
      if (failing.delete(key))
        log("info", `${who}The bot writes its journal to the disk again.`, {
          event: "journal_disk_back",
        })
      return
    }
    if (failing.has(key)) return
    failing.add(key)
    log(
      "warn",
      `${who}The bot cannot write its journal to this computer's disk, so it saves in the Blob store before each order, which is slower. Free space on the disk, or check it. ${sentence(problem)}`,
      { event: "journal_disk_failed" }
    )
  }
}

/** An order that never left. */
const notSent = (request: OrderRequest, now: number, error: string): Order => ({
  ...request,
  orderId: null,
  status: "rejected",
  filledQty: 0,
  avgPrice: null,
  fees: 0,
  createdTs: now,
  updatedTs: now,
  error,
})

/**
 * The same place to trade, with one more look at the lease right before an order
 * leaves. The books were saved under a lease that held, but an order can wait
 * after that. One that only closes a position needs a lease that still holds: a
 * process that stood still could otherwise sell what the next one bought.
 *
 * `isLatest` of the restart place counts more than any lease: a process that started
 * in the place of this one does not wait for its lease (`restart-place.ts`).
 */
export function guarded(
  venue: Venue,
  {
    mayOpen,
    mayClose,
    isLatest = () => true,
    now,
  }: {
    mayOpen: () => boolean
    mayClose: () => boolean
    isLatest?: () => boolean
    now: () => number
  }
): Venue {
  const { gateway } = venue
  const place = gateway.place.bind(gateway)
  const renew = gateway.renew.bind(gateway)
  /** Why nothing may leave under that lease. Null when it may. */
  const problem = (isLeased: () => boolean): string | null => {
    if (!isLatest()) return REPLACED
    return isLeased() ? null : NOT_CONFIRMED
  }
  gateway.place = (request) => {
    const why = problem(request.reduceOnly ? mayClose : mayOpen)
    return why === null
      ? place(request)
      : Promise.resolve(notSent(request, now(), why))
  }
  gateway.renew = (order, expiresTs) => {
    const why = problem(mayOpen)
    return why === null
      ? renew(order, expiresTs)
      : Promise.reject(new Error(why))
  }
  return venue
}
