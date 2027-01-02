/**
 * Reads recordings from a store for a person at a terminal. Everything goes
 * through the reader, so a sealed file stays shut unless a reason is given.
 *
 * It cannot tell a person from an agent, so it counts as an agent: the hours of a series that
 * hold markets sealed for agents (`@ktrader/live/jobs/seal`) stay shut, whatever the reason and
 * however old they are. The recorder's own jobs do not come through here.
 */
import { readFile } from "node:fs/promises"

import type { SignalEntry } from "@ktrader/core"
import { formatPriceWire, formatQtyWire } from "@ktrader/core"
import { SEALED_WORDS } from "@ktrader/live/jobs/seal"

import { FAST_STREAM } from "../fast/feed"
import { fastStore } from "../fast/store"
import { HOUR, hourOf, hourStart, writeLine } from "../format"
import type { Log } from "../log"
import { readHour, readManifest, SealedError } from "../reader"
import type { Unseal } from "../reader"
import { bookAt } from "../replay"
import type { FileStore } from "../stores"
import { readFills } from "./read-fills"
import { isShut } from "./shut"

export const USAGE = `Reads what the recorder stored.

  read list <day>                          what was stored on a day, such as 2026-11-20
  read lines <stream> <hour>               every line of an hour, such as KXBTC15M 2026-11-20T15
  read book <stream> <hour> <ticker> <time>  one order book at a moment, such as 2026-11-20T15:07:30Z
  read fills <paper|real> <file>           whether the books bear out the fills in the lines of that bot's
                                           signal log, one a line. Sums alone, and no sealed hour is opened

Options:
  --from second          read the second copy instead of the primary one
  --unseal "<reason>"    open a file of the newest four weeks. The reason is kept for good.
  --who <name>           who is asking, for the record of unsealed files

The newest four weeks are sealed. Do not unseal a file to look at prices: a test
is only honest on data nobody has seen.`

/** The person asked for something that cannot be done. The message says what to type instead. */
export class UsageError extends Error {
  override readonly name = "UsageError"
}

export interface ReadCommand {
  args: readonly string[]
  primary: FileStore
  second: FileStore | null
  now: number
  out: (text: string) => void
  log: Log
}

/** One line of a signal log in each line of the text. */
const entriesIn = (text: string, file: string): SignalEntry[] =>
  text.split("\n").flatMap((one, i) => {
    if (one.trim() === "") return []
    try {
      const entry = JSON.parse(one) as Partial<SignalEntry> | null
      // Lines are told apart by their hash.
      if (typeof entry?.line?.kind === "string" && entry.hash)
        return [entry as SignalEntry]
    } catch {
      // Said below.
    }
    throw new UsageError(
      `Line ${i + 1} of ${file} is not a line of a signal log. README.md, "Fills against the recorded books", says how to get them.`
    )
  })

const refuseShut = (stream: string, hour: string): void => {
  if (isShut(stream, hour)) throw new SealedError(SEALED_WORDS)
}

export async function readCommand(command: ReadCommand): Promise<void> {
  const { now, out, log } = command
  const words: string[] = []
  const flags = new Map<string, string>()
  for (let i = 0; i < command.args.length; i++) {
    const word = command.args[i] ?? ""
    if (word.startsWith("--")) flags.set(word.slice(2), command.args[++i] ?? "")
    else words.push(word)
  }
  const store =
    flags.get("from") === "second" ? command.second : command.primary
  if (!store)
    throw new UsageError(
      "There is no second copy. RECORDER_SECOND_COPY is set to none."
    )
  const reason = flags.get("unseal")
  const unseal: Unseal | undefined =
    reason === undefined ? undefined : { reason, who: flags.get("who") }
  const options = { now, unseal, log }
  const [verb = "", first = "", second = "", third = "", fourth = ""] = words

  switch (verb) {
    case "list": {
      const manifest = await readManifest(store, first)
      if (!manifest)
        throw new UsageError(
          `Nothing is stored for ${JSON.stringify(first)} in the ${store.label}. Write the day like 2026-11-20.`
        )
      const fast = await readManifest(fastStore(store), first)
      const files = [...manifest.files, ...(fast?.files ?? [])]
      out(`${manifest.day}: ${files.length} files. ${manifest.seal.rule}\n`)
      for (const file of files) {
        const sealed = now < Date.parse(file.sealedUntil)
        const shut = file.stream && file.hour && isShut(file.stream, file.hour)
        const state = shut
          ? "shut until the January test has run"
          : sealed
            ? `sealed until ${file.sealedUntil}`
            : "open"
        const copies = [file.copies.primary, file.copies.second].filter(Boolean)
        out(
          `${file.name}  ${file.bytes} bytes  ${file.stats?.lines ?? "-"} lines  ${file.stats?.gaps.length ?? 0} gaps  ${copies.length} copies  ${state}\n`
        )
      }
      return
    }
    case "lines": {
      refuseShut(first, second)
      const place = first === FAST_STREAM ? fastStore(store) : store
      const hour = await readHour(place, first, second, options)
      for await (const line of hour.lines()) out(writeLine(line))
      return
    }
    case "book": {
      const at = Date.parse(fourth)
      if (Number.isNaN(at))
        throw new UsageError(
          `${JSON.stringify(fourth)} is not a time. Write it like 2026-11-20T15:07:30Z.`
        )
      // Behind the hour's last line the book would be the one of its end, however old.
      if (at < hourStart(second) || at >= hourStart(second) + HOUR)
        throw new UsageError(
          `${fourth} is not in the hour ${second}. Ask for the hour ${hourOf(at)}.`
        )
      refuseShut(first, second)
      const hour = await readHour(store, first, second, options)
      const book = await bookAt(hour.lines(), third, at, hour.laterDoubts)
      if (!book) {
        out(
          `The order book of ${third} is not known exactly at that moment. It was in a gap, or not recorded yet.\n`
        )
        return
      }
      const side = (levels: typeof book.bids): string =>
        levels
          .map(
            ({ price, qty }) =>
              `${formatPriceWire(price)} x ${formatQtyWire(qty)}`
          )
          .join(", ")
      out(`${third} at ${new Date(at).toISOString()}\n`)
      out(`bids: ${side(book.bids) || "none"}\n`)
      out(`asks: ${side(book.asks) || "none"}\n`)
      return
    }
    case "fills": {
      if ((first !== "paper" && first !== "real") || second === "")
        throw new UsageError(
          "Write read fills paper <file> or read fills real <file>. Other bots can be in a blind test, where the time of an order is a signal."
        )
      const entries = entriesIn(await readFile(second, "utf8"), second)
      const found = await readFills(entries, first === "paper", store, now)
      out(`${JSON.stringify(found, null, 2)}\n`)
      return
    }
    default:
      throw new UsageError(USAGE)
  }
}
