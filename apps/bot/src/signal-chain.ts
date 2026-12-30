/**
 * What happens when the signal log holds a line that this bot did not write.
 *
 * Nothing may be added to such a log, and nothing in it may be lost. So its files
 * are put aside as they are, into a folder that is named after the moment, and a
 * new log begins at line 1. Its first line names the last line that the bot had
 * written to the old one.
 */
import type { SignalHead, SignalLine } from "@ktrader/core"
import { botFolder } from "@ktrader/db"
import type { BotOwner, BotSaved, DocumentStore } from "@ktrader/db"
import { chainSignal, NO_SIGNALS } from "@ktrader/db"

/** What a line can say on top when it began a new log or speaks of a signal in the old one. */
export type MovedLine = SignalLine & {
  /** The end of the old log, as this bot had written it. */
  previous?: SignalHead
  /** The number that the signal had in the old log. `signal` is 0 then: there is no such line in this log. */
  oldSignal?: number
}

export const oldSignalsFolder = (owner: BotOwner, ts: number): string =>
  `${botFolder(owner)}signals-${ts}/`

/**
 * Puts the files of the signal log aside, one after the other. A file goes only
 * once a copy with its bytes is there. Safe to repeat until it has worked, and
 * safe to stop anywhere: the next try goes on with the files that are left.
 *
 * A copy is never written over. When a file of the same name turns up with other
 * bytes, as the first file of a new log would, it goes beside the copy under a
 * name with a number. So no line is lost, whoever wrote it.
 *
 * @param goOn Asked before every file. False ends the work: the caller no longer
 *   holds the bot's lease, and another process does this now.
 * @returns Whether every file is aside.
 */
export async function putSignalsAside(
  store: DocumentStore,
  owner: BotOwner,
  ts: number,
  goOn: () => boolean = () => true
): Promise<boolean> {
  const from = `${botFolder(owner)}signals/`
  const to = oldSignalsFolder(owner, ts)
  const names: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(from, next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
  } while (next !== null)
  for (const name of names) {
    if (!goOn()) return false
    const found = await store.read(name)
    if (!found) continue
    await keepCopy(store, to + name.slice(from.length), found.body)
    if (!goOn()) return false
    await store.remove([name])
  }
  return true
}

/** Writes `body` where there is nothing yet. Where other bytes are, it tries the next name. */
async function keepCopy(
  store: DocumentStore,
  name: string,
  body: Uint8Array
): Promise<void> {
  for (let copy = 1; ; copy += 1) {
    const at = copy === 1 ? name : `${name}.${copy}`
    if ((await store.compareAndSwap(at, body, null)) !== null) return
    // Somebody was first: an earlier try of this work, or this very write after a dropped connection.
    const there = await store.read(at)
    if (there && Buffer.compare(there.body, body) === 0) return
  }
}

/**
 * The lines that are not in the log yet, as the beginning of a new one. Signals
 * that went into the old log are not followed any further.
 */
export function newChain(signals: BotSaved["signals"]): BotSaved["signals"] {
  const [first] = signals.outbox
  const previous: SignalHead = first
    ? { seq: first.seq - 1, hash: first.prev }
    : signals.head
  const numbers = new Map<number, number>()
  const outbox: BotSaved["signals"]["outbox"] = []
  let head = NO_SIGNALS
  for (const { seq, line } of signals.outbox) {
    const moved: MovedLine = outbox.length === 0 ? { ...line, previous } : line
    const entry = chainSignal(head, renumbered(moved, numbers))
    numbers.set(seq, entry.seq)
    outbox.push(entry)
    head = { seq: entry.seq, hash: entry.hash }
  }
  return {
    ...signals,
    head,
    outbox,
    watching: signals.watching.flatMap((one) => {
      const seq = numbers.get(one.seq)
      return seq === undefined ? [] : [{ ...one, seq }]
    }),
  }
}

function renumbered(
  line: MovedLine,
  numbers: ReadonlyMap<number, number>
): MovedLine {
  if (!("signal" in line)) return line
  const signal = numbers.get(line.signal)
  return signal === undefined
    ? { ...line, signal: 0, oldSignal: line.signal }
    : { ...line, signal }
}
