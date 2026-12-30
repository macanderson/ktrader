import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { getViewer, memoryStore, readBotControl } from "@ktrader/db"
import { afterAll, describe, expect, it } from "vitest"

import { runCommand, USAGE } from "./run-command"
import { OPEN } from "./testing/bench"

const viewer = await getViewer()
const real = { ...viewer, side: "real" as const }

describe("a run started and stopped without the web app", () => {
  it("starts and stops the side that is named, and no other", async () => {
    const store = memoryStore()
    expect(await runCommand(store, ["start", "paper"], OPEN)).toMatchObject({
      ok: true,
      lines: [expect.stringContaining("paper: set to on")],
    })
    expect((await readBotControl(store, viewer)).control).toMatchObject({
      enabled: true,
      armedTs: OPEN,
      armedUntil: null,
    })
    expect((await readBotControl(store, real)).control.enabled).toBe(false)

    await runCommand(store, ["start", "real", "2"], OPEN)
    expect((await readBotControl(store, real)).control).toMatchObject({
      enabled: true,
      mode: "live",
      armedUntil: OPEN + 7_200_000,
    })

    await runCommand(store, ["stop", "paper", "sell"], OPEN)
    expect((await readBotControl(store, viewer)).control).toMatchObject({
      enabled: false,
      flattenOnStop: true,
    })
    expect((await readBotControl(store, real)).control.enabled).toBe(true)
    await runCommand(store, ["stop", "real"], OPEN)
    expect((await readBotControl(store, real)).control.enabled).toBe(false)
  })

  it("says that no bot runs, and changes nothing when asked for the status", async () => {
    const store = memoryStore()
    const { ok, lines } = await runCommand(store, ["status"], OPEN)
    expect(ok).toBe(true)
    expect(lines).toEqual([
      expect.stringContaining("paper: set to off. no bot is running"),
      expect.stringContaining("real: set to off. no bot is running"),
    ])
    expect((await readBotControl(store, viewer)).problem).toBe("missing")
  })

  it.each([
    [[]],
    [["start"]],
    [["start", "demo"]],
    [["start", "paper", "soon"]],
    [["start", "paper", "0"]],
    [["stop", "paper", "now"]],
    [["stop", "real", "sell"]],
    [["start", "real", "1", "more"]],
  ])("changes nothing for %j", async (args) => {
    const store = memoryStore()
    expect((await runCommand(store, args, OPEN)).ok).toBe(false)
    expect((await readBotControl(store, viewer)).problem).toBe("missing")
    expect((await readBotControl(store, real)).problem).toBe("missing")
  })

  it("names every command when it does not understand one", async () => {
    expect(await runCommand(memoryStore(), ["go"], OPEN)).toEqual({
      ok: false,
      lines: USAGE,
    })
  })
})

describe("pnpm bot:run", () => {
  const script = fileURLToPath(
    new URL("../deploy/aws/run-server.sh", import.meta.url)
  )
  const bin = mkdtempSync(join(tmpdir(), "bot-run-"))
  afterAll(() => {
    rmSync(bin, { recursive: true, force: true })
  })
  /** Stand-ins: the first call answers with the server, the second prints what it was told to run. */
  for (const [name, body] of [
    ["aws", 'case "$*" in *describe*) echo i-123 ;; *) echo "$*" ;; esac'],
    ["session-manager-plugin", "true"],
  ] as const) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  const env = { PATH: `${bin}:/usr/bin:/bin` }

  it("runs the command on the bot's server", () => {
    const said = execFileSync("bash", [script, "start", "real", "2"], { env })
    expect(String(said)).toContain(
      "sudo /usr/local/bin/ktrader-bot run start real 2"
    )
  })

  it.each([[["start", "real; reboot"]], [["start", '"']], [["reboot"]], [[]]])(
    "sends nothing to the server for %j",
    (args) => {
      const { status, stdout } = spawnSync("bash", [script, ...args], { env })
      expect(status).toBe(1)
      expect(String(stdout)).toBe("")
    }
  )
})
