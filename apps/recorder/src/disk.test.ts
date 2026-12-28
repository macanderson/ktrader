import { describe, expect, it } from "vitest"

import { freeBytes, isDiskFull } from "./disk"
import { cleanFolders, tempFolder } from "./testing/files"

describe("the room left on the disk", () => {
  it("is known for a folder that exists", async () => {
    const free = await freeBytes(tempFolder())
    cleanFolders()
    expect(free).toBeGreaterThan(0)
  })

  it("is unknown for a folder that does not", async () => {
    expect(await freeBytes("/no/such/folder/anywhere")).toBeNull()
  })

  it("tells a full disk from any other error", () => {
    const failure = (code: string): Error =>
      Object.assign(new Error(code), { code })
    expect(isDiskFull(failure("ENOSPC"))).toBe(true)
    expect(isDiskFull(failure("EDQUOT"))).toBe(true)
    expect(isDiskFull(failure("EACCES"))).toBe(false)
    expect(isDiskFull(new Error("ENOSPC"))).toBe(false)
    expect(isDiskFull("ENOSPC")).toBe(false)
  })
})
