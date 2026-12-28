/** Stores with recorded hours in them, made the way the recorder makes them: journal, then archive. */
import { join } from "node:path"

import { Archive } from "../archive"
import { HOUR, hourOf, hourStart } from "../format"
import type { Line } from "../format"
import { Journal } from "../journal"
import { tempFolder } from "./files"
import { ManualClock } from "./manual-clock"
import { testStore } from "./stores"
import type { TestStore } from "./stores"

export interface Recording {
  primary: TestStore
  second: TestStore
  archive: Archive
  clock: ManualClock
  /** The folder where finished files wait, laid out as in the stores. */
  spool: string
  logs: string[]
  /**
   * Writes lines to their streams, each into the hour it arrived in, then
   * closes every hour before `endHour` and waits until both copies are made.
   */
  record(
    lines: readonly [stream: string, line: Line][],
    endHour: string
  ): Promise<void>
}

/** Starts recording `streams` at the top of `startHour`. */
export async function recording(
  streams: readonly string[],
  startHour: string
): Promise<Recording> {
  const root = tempFolder()
  const spool = join(root, "spool")
  const clock = new ManualClock(hourStart(startHour))
  const primary = testStore("primary store")
  const second = testStore("second copy")
  const logs: string[] = []
  const archive = await Archive.open({
    dir: spool,
    primary,
    second,
    clock,
    random: () => 1,
    log: (_, message) => logs.push(message),
  })
  const { journal } = await Journal.open(
    {
      dir: join(root, "wal"),
      onClosed: (closed) => {
        archive.add(closed)
      },
      onError: (error) => {
        throw error
      },
    },
    clock.now()
  )
  for (const stream of streams) journal.add(stream)
  journal.roll(clock.now())

  return {
    primary,
    second,
    archive,
    clock,
    spool,
    logs,
    async record(lines, endHour) {
      const sorted = [...lines].sort(([, a], [, b]) => a.seenTs - b.seenTs)
      let written = 0
      for (;;) {
        const next = hourStart(hourOf(clock.now())) + HOUR
        for (
          let one = sorted[written];
          one && one[1].seenTs < next;
          one = sorted[++written]
        )
          journal.write(...one)
        if (next > hourStart(endHour)) break
        clock.advance(next - clock.now())
        journal.roll(clock.now())
      }
      await journal.flush()
      await archive.settled()
    },
  }
}
