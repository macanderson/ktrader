import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { DAY, HOUR, MINUTE } from "./format"
import { Room } from "./room"
import { cleanFolders, tempFolder } from "./testing/files"

const MB = 1024 * 1024
const NOW = Date.UTC(2027, 0, 5, 12, 30)
const LINES = { lowBytes: 20_480 * MB, needBytes: 1_024 * MB }

afterEach(cleanFolders)

/** Free space as it really goes: down by `hour` until the hour is compressed, a little lower each day. */
function sawtooth(room: Room, start: number, perDay: number): void {
  for (let ts = NOW - 30 * HOUR; ts <= NOW; ts += 5 * MINUTE) {
    const into = ((ts % HOUR) + HOUR) % HOUR
    const days = (ts - (NOW - 30 * HOUR)) / DAY
    room.see((start - perDay * days - (6_000 * into) / HOUR) * MB, ts)
  }
}

describe("the room on the disk", () => {
  it("says nothing while an hour fills the disk and gives the room back", () => {
    const room = new Room(join(tempFolder(), "disk.json"))
    sawtooth(room, 40_000, 0)
    expect(room.warning(NOW, LINES)).toBeNull()
  })

  it("warns while there is still room for some hours", () => {
    const room = new Room(join(tempFolder(), "disk.json"))
    sawtooth(room, 22_000, 0)
    expect(room.warning(NOW, LINES)).toMatch(
      /^The disk is getting full: less than 19 GB were free .* and 20 GB are wanted\. Recording stops at 1 GB\. Make it larger/
    )
  })

  it("warns days before the disk is full, also after a restart, and not when that is far away", () => {
    const path = join(tempFolder(), "disk.json")
    sawtooth(new Room(path), 100_000, 20_000)
    expect(new Room(path).warning(NOW, LINES)).toMatch(
      /^The disk will be full in about 3 days: /
    )
    const slow = new Room(join(tempFolder(), "disk.json"))
    sawtooth(slow, 100_000, 2_000)
    expect(slow.warning(NOW, LINES)).toBeNull()
  })

  it("starts anew from a file that cannot be read", () => {
    const room = new Room("/proc/no-such-folder/disk.json")
    room.see(50_000 * MB, NOW)
    expect(room.warning(NOW, LINES)).toBeNull()
  })
})
