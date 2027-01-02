import { execFileSync, spawnSync } from "node:child_process"
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { DOLLAR } from "@ktrader/core"
import {
  PAPER_RUN_LIMITS,
  paperRunMoney,
} from "@ktrader/core/go-live/paper-run"
import { ENTRIES_BY_CHANGE } from "@ktrader/core/rules/pace-test"
import {
  changeBotControl,
  getViewer,
  memoryStore,
  readBotControl,
  startPaperRun,
} from "@ktrader/db"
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

  it.each([
    ["is on", false],
    ["was stopped", true],
  ])("goes on with a paper run that %s", async (_name, isStopped) => {
    const store = memoryStore()
    await startPaperRun(store, viewer, OPEN, true)
    if (isStopped) await runCommand(store, ["stop", "paper"], OPEN + 1_000)
    const before = (await readBotControl(store, viewer)).control
    const { ok, lines } = await runCommand(
      store,
      ["start", "paper"],
      OPEN + 2_000
    )
    expect([ok, lines[0]]).toEqual([
      true,
      expect.stringContaining("The paper run goes on"),
    ])
    const after = (await readBotControl(store, viewer)).control
    expect(after).toMatchObject({
      enabled: true,
      plan: before.plan,
      limits: before.limits,
      money: before.money,
    })
  })

  it("begins a new paper run for one with the lines of before, and says so", async () => {
    const store = memoryStore()
    await startPaperRun(store, viewer, OPEN, true)
    await changeBotControl(store, viewer, OPEN + 1, ({ limits }) => ({
      limits: { ...limits, maxDrawdown: 100 * DOLLAR },
    }))
    const { lines } = await runCommand(store, ["start", "paper"], OPEN + 2_000)
    expect(lines[0]).toContain("a new paper run was started")
    expect((await readBotControl(store, viewer)).control).toMatchObject({
      enabled: true,
      limits: PAPER_RUN_LIMITS,
      money: paperRunMoney(OPEN + 2_000),
    })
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

  it("refuses real money to a rule that follows every change, and lets it trade on paper", async () => {
    const store = memoryStore()
    for (const who of [viewer, real])
      await changeBotControl(store, who, OPEN, () => ({
        plan: {
          ...{ kind: "rule", rule: ENTRIES_BY_CHANGE },
          ...{ counted: false, checksum: null },
        },
      }))
    const { ok, lines } = await runCommand(store, ["start", "real"], OPEN + 1)
    expect(ok).toBe(false)
    expect(lines.join(" ")).toContain("has not passed its test")
    expect((await readBotControl(store, real)).control.enabled).toBe(false)
    expect((await runCommand(store, ["start", "paper"], OPEN + 1)).ok).toBe(
      true
    )
  })

  it("starts for every part of an hour that it is given", async () => {
    const store = memoryStore()
    // 1.1 times 3,600,000 is no whole number for a computer.
    const { ok } = await runCommand(store, ["start", "real", "1.1"], OPEN)
    expect(ok).toBe(true)
    const { control } = await readBotControl(store, real)
    expect(control.armedUntil).toBe(OPEN + 3_960_000)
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

  /** AWS that knows only the servers in `stacks`. Without `stacks` it knows nobody. */
  const withStacks = (stacks: Record<string, string> | null) => {
    const folder = mkdtempSync(join(bin, "aws-"))
    const cases = Object.entries(stacks ?? {})
      .map(([stack, server]) => `*"--stack-name ${stack} "*) echo ${server} ;;`)
      .join("\n")
    const other = stacks
      ? "Stack 'x' does not exist"
      : "The security token included in the request is expired"
    writeFileSync(
      join(folder, "aws"),
      `#!/bin/sh\necho "$*" >>${folder}/calls\ncase "$*" in\n*start-session*) echo "$*" ;;\n${cases}\n*) echo "An error occurred: ${other}" >&2; exit 254 ;;\nesac\n`
    )
    chmodSync(join(folder, "aws"), 0o755)
    const result = spawnSync("bash", [script, "stop", "real"], {
      env: { PATH: `${folder}:${env.PATH}` },
    })
    const calls = readFileSync(join(folder, "calls"), "utf8")
    return {
      ...{ status: result.status, calls },
      ...{ said: String(result.stdout), error: String(result.stderr) },
    }
  }

  it.each([
    ["a server of its own", { "ktrader-bot": "i-bot" }, "i-bot"],
    ["the recorder's server", { "ktrader-recorder": "i-rec" }, "i-rec"],
    [
      "a server of its own beside the recorder's",
      { "ktrader-bot": "i-bot", "ktrader-recorder": "i-rec" },
      "i-bot",
    ],
  ])("finds the bot on %s", (_name, stacks, server) => {
    const { status, said } = withStacks(stacks)
    expect(status).toBe(0)
    expect(said).toContain(`ssm start-session --target ${server} `)
  })

  it("says what AWS says when it cannot tell, and asks for no other server", () => {
    const { status, calls, error } = withStacks(null)
    expect(status).toBe(1)
    expect(error).toContain("token included in the request is expired")
    expect(error).toContain("Nothing was changed.")
    expect(calls.trim().split("\n")).toHaveLength(1)
  })

  it("names both stacks when neither is there", () => {
    const { status, error } = withStacks({})
    expect(status).toBe(1)
    expect(error).toContain("ktrader-bot")
    expect(error).toContain("ktrader-recorder")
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
