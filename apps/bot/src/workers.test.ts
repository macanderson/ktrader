import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { describe, expect, it } from "vitest"

const folder = fileURLToPath(new URL("..", import.meta.url))

describe("real threads", () => {
  it("hear each other, lose no line at their end, and say how they ended", async () => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "src/testing/threads-probe.ts"],
      { cwd: folder, maxBuffer: 1e7 }
    )
    const lines = stdout.trim().split("\n")
    // The thread that failed wrote down why, and nothing else of the process ended.
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      event: "crashed",
      message: "The bot crashed: This thread is broken.",
    })
    const said = lines.slice(1)
    expect(said.filter((line) => !line.startsWith("line "))).toEqual([
      "crashed with 1",
      `heard [{"id":"real","share":10000,"isOn":false,"series":["KXBTC15M"],"account":0}]`,
      "thread runs real",
      "thread is done",
      "ended with 0",
    ])
    expect(said.filter((line) => line.startsWith("line "))).toHaveLength(2_000)
  })
})
