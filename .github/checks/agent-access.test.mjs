/** scripts/agent-access.mjs, against a stand-in for the AWS CLI and for ktrader. */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { after, describe, it } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseEnv } from "node:util"

const SCRIPT = fileURLToPath(
  new URL("../../scripts/agent-access.mjs", import.meta.url)
)
const TOP = mkdtempSync(join(tmpdir(), "agent-access-"))
after(() => rmSync(TOP, { recursive: true, force: true }))

/** Keeps what AWS would, in state.json. A password works once the machines restarted with it. */
const AWS = `#!/usr/bin/env node
const { appendFileSync, readFileSync, statSync, writeFileSync } = require("node:fs")
const args = process.argv.slice(2)
const at = process.env.STAND_IN
const state = JSON.parse(readFileSync(at, "utf8"))
appendFileSync(at + ".calls", args.join(" ") + "\\n")
const file = args[args.indexOf("--cli-input-json") + 1].replace("file://", "")
const input = () => {
  state.inputs = [...(state.inputs ?? []), { file, mode: statSync(file).mode & 0o777 }]
  return JSON.parse(readFileSync(file, "utf8"))
}
const refuse = (why) => {
  console.error(why)
  process.exit(1)
}
let answer = {}
if (args[0] === "sts") {
  if (state.isSignedOut) refuse("Your session has expired.")
} else if (args[1] === "put-parameter") {
  const sent = input()
  if (state.refuses) refuse("no access for " + sent.Value)
  state.parameter = sent
} else if (args[1] === "send-command") {
  state.command = input()
  state.looks = 0
  answer = { Command: { CommandId: "c-1" } }
} else if (args[1] === "list-commands") {
  state.looks += 1
  const status = state.looks < 3 ? "InProgress" : state.breaks ? "Failed" : "Success"
  if (status === "Success") state.live = state.parameter.Value
  // At first AWS does not list it yet.
  answer = { Commands: state.looks === 1 ? [] : [{ Status: status }] }
} else refuse("unknown")
writeFileSync(at, JSON.stringify(state))
console.log(JSON.stringify(answer))
`

/** The clipboard of a Mac. */
const PBCOPY = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs")
writeFileSync(process.env.STAND_IN + ".clipboard", readFileSync(0))
`

/** ktrader, inside the process of the script. With `isHalf` only every second answer knows it. */
const SITE = `
import { readFileSync } from "node:fs"
let asked = 0
globalThis.fetch = async (url, { headers, method, body }) => {
  const state = JSON.parse(readFileSync(process.env.STAND_IN, "utf8"))
  const isKnown =
    (method === "POST"
      ? url === "https://mcp.ktrader.app/mcp" && JSON.parse(body).method === "ping"
      : url.startsWith("https://api.ktrader.app/api/")) &&
    headers.Authorization === "Bearer " + state.live &&
    !(state.isHalf && asked++ % 2 === 1)
  return Response.json({}, { status: isKnown ? 200 : 401 })
}
`

let count = 0
function bench({ env, ignores = true, ...given } = {}) {
  const root = join(TOP, String((count += 1)))
  const bin = join(root, "bin")
  mkdirSync(join(root, "apps/cli/bin"), { recursive: true })
  mkdirSync(bin)
  writeFileSync(join(root, "apps/cli/bin/ktrader.mjs"), "")
  writeFileSync(join(root, ".gitignore"), ignores ? ".env.local\n" : "")
  if (env !== undefined) writeFileSync(join(root, ".env.local"), env)
  writeFileSync(join(bin, "aws"), AWS)
  chmodSync(join(bin, "aws"), 0o755)
  writeFileSync(join(bin, "pbcopy"), PBCOPY)
  chmodSync(join(bin, "pbcopy"), 0o755)
  writeFileSync(join(bin, "site.mjs"), SITE)
  const state = join(root, "state.json")
  writeFileSync(state, JSON.stringify(given))
  writeFileSync(`${state}.calls`, "")
  execFileSync("git", ["init", "-q"], { cwd: root })
  return {
    root,
    run: (...args) => {
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [
          "--import",
          pathToFileURL(join(bin, "site.mjs")).href,
          SCRIPT,
          ...args,
        ],
        {
          // From a folder further down, as a person may type it.
          cwd: join(root, "apps"),
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${bin}${delimiter}${process.env.PATH}`,
            STAND_IN: state,
            KTRADER_TEST_PAUSE_MS: "0",
          },
        }
      )
      return { status, said: stdout + stderr }
    },
    file: () => readFileSync(join(root, ".env.local"), "utf8"),
    saved: () => parseEnv(readFileSync(join(root, ".env.local"), "utf8")),
    aws: () => JSON.parse(readFileSync(state, "utf8")),
    /** Changes how the stand-ins behave from now on. */
    set: (changes) => {
      const now = JSON.parse(readFileSync(state, "utf8"))
      writeFileSync(state, JSON.stringify({ ...now, ...changes }))
    },
    calls: () => readFileSync(`${state}.calls`, "utf8"),
    clipboard: () => readFileSync(`${state}.clipboard`, "utf8"),
  }
}

describe("agent-access", () => {
  it("saves a password, gives it to the backend and restarts one machine after the other", () => {
    const { root, run, saved, aws, calls } = bench()
    const { status, said } = run()
    assert.equal(status, 0, said)
    const { KTRADER_TOKEN: token } = saved()
    assert.match(token, /^[A-Za-z0-9]{48}$/)
    assert.equal(statSync(join(root, ".env.local")).mode & 0o777, 0o600)
    const { parameter, command, inputs } = aws()
    assert.deepEqual(parameter, {
      ...{ Name: "/ktrader/web/AGENT_ACCESS_TOKEN", Value: token },
      ...{ Type: "SecureString", Overwrite: true },
    })
    assert.deepEqual(command.Targets, [
      {
        Key: "tag:Name",
        Values: ["ktrader-backend-a", "ktrader-backend-b"],
      },
    ])
    assert.equal(command.MaxConcurrency, "1")
    assert.equal(command.MaxErrors, "0")
    assert.ok(!JSON.stringify(command).includes(token))
    assert.ok(!said.includes(token), "The password was printed.")
    assert.ok(!calls().includes(token), "The password was an argument.")
    for (const { file, mode } of inputs) {
      assert.equal(mode, 0o600)
      assert.ok(!existsSync(file), "A file with the password was left.")
    }
  })

  it("keeps the rest of the file, and what works already", () => {
    const { run, file, calls } = bench({
      env: "# mine\nOTHER=1\nKTRADER_TOKEN=short\nLAST=2",
    })
    assert.equal(run().status, 0)
    const first = file()
    assert.match(first, /^# mine\nOTHER=1\nKTRADER_TOKEN=\w{48}\nLAST=2\n$/)
    const { status, said } = run()
    assert.equal(status, 0)
    assert.match(said, /Nothing to change/)
    assert.equal(file(), first)
    assert.equal(calls().match(/send-command/g).length, 1)
  })

  it("makes a new one when asked", () => {
    const { run, saved, aws } = bench()
    run()
    const { KTRADER_TOKEN: old } = saved()
    assert.equal(run("--new").status, 0)
    assert.notEqual(saved().KTRADER_TOKEN, old)
    assert.equal(aws().live, saved().KTRADER_TOKEN)
  })

  it("restarts again when only one machine knows it", () => {
    const { run, set, calls } = bench()
    run()
    set({ isHalf: true })
    const { status, said } = run()
    assert.equal(status, 1)
    assert.match(said, /answered with 401/)
    assert.equal(calls().match(/send-command/g).length, 2)
  })

  it("makes the widgets a password of their own, and copies their setup code", () => {
    const { run, saved, aws, calls, clipboard } = bench()
    run()
    const { KTRADER_TOKEN: agents } = saved()
    const { status, said } = run("--widget")
    assert.equal(status, 0, said)
    const { KTRADER_WIDGET_TOKEN: token } = saved()
    assert.match(token, /^[A-Za-z0-9]{48}$/)
    assert.equal(aws().parameter.Name, "/ktrader/web/KTRADER_WIDGET_TOKEN")
    assert.equal(aws().parameter.Value, token)
    const code = clipboard()
    assert.deepEqual(JSON.parse(Buffer.from(code, "base64url").toString()), {
      ...{ address: "https://api.ktrader.app", token },
    })
    for (const secret of [token, code]) {
      assert.ok(!said.includes(secret), "A password was printed.")
      assert.ok(!calls().includes(secret), "A password was an argument.")
    }
    assert.equal(run("--widget", "--new").status, 0)
    assert.notEqual(saved().KTRADER_WIDGET_TOKEN, token)
    assert.equal(saved().KTRADER_TOKEN, agents)
  })

  it("makes the agents that come over MCP a password of their own", () => {
    const { run, saved, aws, calls } = bench()
    run()
    const { KTRADER_TOKEN: agents } = saved()
    const { status, said } = run("--mcp")
    assert.equal(status, 0, said)
    const { KTRADER_MCP_TOKEN: token } = saved()
    assert.match(token, /^[A-Za-z0-9]{48}$/)
    assert.equal(aws().parameter.Name, "/ktrader/web/KTRADER_MCP_TOKEN")
    assert.equal(aws().parameter.Value, token)
    assert.equal(saved().KTRADER_TOKEN, agents)
    assert.match(said, /https:\/\/mcp\.ktrader\.app\/mcp/)
    assert.ok(said.includes("grep '^KTRADER_MCP_TOKEN=' "), said)
    assert.ok(!said.includes(token), "A password was printed.")
    assert.ok(!calls().includes(token), "A password was an argument.")
    assert.equal(run("--mcp", "--widget").status, 1)
  })

  it("says so when a machine does not come back, and goes on in the next run", () => {
    const { run, saved, set, aws } = bench({ breaks: true })
    const { status, said } = run()
    assert.equal(status, 1)
    assert.match(said, /did not restart as it should: Failed/)
    const { KTRADER_TOKEN: token } = saved()
    set({ breaks: false })
    assert.equal(run().status, 0)
    assert.equal(aws().live, token)
  })

  it("writes nothing when nobody is signed in", () => {
    const { root, run } = bench({ isSignedOut: true })
    const { status, said } = run()
    assert.equal(status, 1)
    assert.match(said, /aws login --profile ktrader --region us-east-2/)
    assert.ok(!existsSync(join(root, ".env.local")))
  })

  it("does nothing where Git would take the file", () => {
    const { run, aws } = bench({ ignores: false })
    const { status, said } = run()
    assert.equal(status, 1)
    assert.match(said, /does not ignore/)
    assert.equal(aws().parameter, undefined)
  })

  it("prints no password when AWS refuses, and has it saved", () => {
    const { run, saved } = bench({ refuses: true })
    const { status, said } = run()
    assert.equal(status, 1)
    assert.match(said, /no access for \[password\]/)
    assert.equal(saved().KTRADER_TOKEN.length, 48)
  })
})
