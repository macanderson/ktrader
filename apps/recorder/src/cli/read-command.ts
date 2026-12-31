/**
 * Reads recordings from a store for a person at a terminal. Everything goes
 * through the reader, so a sealed file stays shut unless a reason is given.
 */
import { formatPriceWire, formatQtyWire } from "@ktrader/core"

import { HOUR, hourOf, hourStart, writeLine } from "../format"
import type { Log } from "../log"
import { readHour, readManifest } from "../reader"
import type { Unseal } from "../reader"
import { bookAt } from "../replay"
import type { FileStore } from "../stores"

export const USAGE = `Reads what the recorder stored.

  read list <day>                          what was stored on a day, such as 2026-11-20
  read lines <stream> <hour>               every line of an hour, such as KXBTC15M 2026-11-20T15
  read book <stream> <hour> <ticker> <time>  one order book at a moment, such as 2026-11-20T15:07:30Z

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
      out(
        `${manifest.day}: ${manifest.files.length} files. ${manifest.seal.rule}\n`
      )
      for (const file of manifest.files) {
        const sealed = now < Date.parse(file.sealedUntil)
        const copies = [file.copies.primary, file.copies.second].filter(Boolean)
        out(
          `${file.name}  ${file.bytes} bytes  ${file.stats?.lines ?? "-"} lines  ${file.stats?.gaps.length ?? 0} gaps  ${copies.length} copies  ${sealed ? `sealed until ${file.sealedUntil}` : "open"}\n`
        )
      }
      return
    }
    case "lines": {
      const hour = await readHour(store, first, second, options)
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
    default:
      throw new UsageError(USAGE)
  }
}
