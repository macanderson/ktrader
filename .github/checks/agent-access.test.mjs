/** scripts/agent-access.mjs, against a stand-in for the Vercel CLI and for the site. */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  chmodSync,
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

/** Keeps what Vercel would, in state.json. A password works once production was deployed with it. */
const VERCEL = `#!/usr/bin/env node
const { readFileSync, writeFileSync, appendFileSync } = require("node:fs")
const args = process.argv.slice(2)
const at = process.env.STAND_IN
const state = JSON.parse(readFileSync(at, "utf8"))
appendFileSync(at + ".calls", args.join(" ") + "\\n")
const body = () => JSON.parse(readFileSync(0, "utf8"))
const [what, path] = args
let answer = {}
if (what === "api") {
  if (path.startsWith("/v9/projects/")) answer = { id: "prj_1", protectionBypass: state.bypasses }
  else if (path.includes("/protection-bypass")) {
    const { generate, revoke, update } = body()
    if (update) state.main = update.secret
    if (revoke && revoke.secret === (state.main ?? Object.keys(state.bypasses)[0])) process.exit(1)
    if (generate) state.bypasses[generate.secret] = {}
    if (revoke) delete state.bypasses[revoke.secret]
  } else if (path.includes("/env?upsert=true")) {
    const sent = body()
    if (state.refuses) {
      console.error("no access for " + sent.value)
      process.exit(1)
    }
    state.env = sent
  } else if (path.startsWith("/v6/deployments"))
    answer = { deployments: [{ url: "failed", state: "ERROR" }, { url: "newest", state: "BUILDING" }, { url: "older", state: "READY" }] }
} else if (what === "redeploy") {
  state.live = state.env.value
  state.redeployed = path
}
writeFileSync(at, JSON.stringify(state))
console.log(JSON.stringify(answer))
`

/** The site, inside the process of the script. */
const SITE = `
import { readFileSync } from "node:fs"
globalThis.fetch = async (url, { headers }) => {
  const state = JSON.parse(readFileSync(process.env.STAND_IN, "utf8"))
  if (!Object.hasOwn(state.bypasses, headers["x-vercel-protection-bypass"]))
    return Response.json({ protection: {} }, { status: 401 })
  const isKnown = headers.Authorization === "Bearer " + state.live
  return Response.json({}, { status: isKnown ? 200 : 401 })
}
`

let count = 0
function bench({ env, ignores = true, refuses = false } = {}) {
  const root = join(TOP, String((count += 1)))
  const bin = join(root, "bin")
  mkdirSync(join(root, "apps/cli/bin"), { recursive: true })
  mkdirSync(bin)
  writeFileSync(join(root, "apps/cli/bin/ktrader.mjs"), "")
  writeFileSync(join(root, ".gitignore"), ignores ? ".env.local\n" : "")
  if (env !== undefined) writeFileSync(join(root, ".env.local"), env)
  writeFileSync(join(bin, "vercel"), VERCEL)
  chmodSync(join(bin, "vercel"), 0o755)
  writeFileSync(join(bin, "site.mjs"), SITE)
  const state = join(root, "state.json")
  writeFileSync(state, JSON.stringify({ bypasses: {}, refuses }))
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
    vercel: () => JSON.parse(readFileSync(state, "utf8")),
    calls: () => readFileSync(`${state}.calls`, "utf8"),
  }
}

describe("agent-access", () => {
  it("saves two passwords, sets them in Vercel and deploys the newest again", () => {
    const { root, run, saved, vercel, calls } = bench()
    const { status, said } = run()
    assert.equal(status, 0, said)
    const { KTRADER_TOKEN: token, VERCEL_AUTOMATION_BYPASS_SECRET: bypass } =
      saved()
    assert.match(token, /^[A-Za-z0-9]{48}$/)
    assert.match(bypass, /^[A-Za-z0-9]{32}$/)
    assert.equal(statSync(join(root, ".env.local")).mode & 0o777, 0o600)
    const state = vercel()
    assert.deepEqual(state.env, {
      key: "AGENT_ACCESS_TOKEN",
      value: token,
      type: "sensitive",
      target: ["production"],
    })
    assert.deepEqual(Object.keys(state.bypasses), [bypass])
    assert.equal(state.redeployed, "newest")
    for (const secret of [token, bypass]) {
      assert.ok(!said.includes(secret), "A password was printed.")
      assert.ok(!calls().includes(secret), "A password was an argument.")
    }
  })

  it("keeps the rest of the file, and what works already", () => {
    const { run, file, calls } = bench({
      env: "# mine\nOTHER=1\nKTRADER_TOKEN=short\nLAST=2",
    })
    assert.equal(run().status, 0)
    const first = file()
    assert.match(
      first,
      /^# mine\nOTHER=1\nKTRADER_TOKEN=\w{48}\nLAST=2\nVERCEL_AUTOMATION_BYPASS_SECRET=\w{32}\n$/
    )
    const { status, said } = run()
    assert.equal(status, 0)
    assert.match(said, /Nothing to change/)
    assert.equal(file(), first)
    assert.equal(calls().match(/^redeploy/gm).length, 1)
  })

  it("makes new ones when asked, and takes the old bypass back", () => {
    const { run, saved, vercel } = bench()
    run()
    const old = saved()
    assert.equal(run("--new").status, 0)
    const fresh = saved()
    assert.notEqual(fresh.KTRADER_TOKEN, old.KTRADER_TOKEN)
    assert.deepEqual(Object.keys(vercel().bypasses), [
      fresh.VERCEL_AUTOMATION_BYPASS_SECRET,
    ])
    assert.equal(vercel().live, fresh.KTRADER_TOKEN)
  })

  it("does nothing where Git would take the file", () => {
    const { run, vercel } = bench({ ignores: false })
    const { status, said } = run()
    assert.equal(status, 1)
    assert.match(said, /does not ignore/)
    assert.deepEqual(vercel().bypasses, {})
  })

  it("prints no password when Vercel refuses, and has it saved", () => {
    const { run, saved } = bench({ refuses: true })
    const { status, said } = run()
    assert.equal(status, 1)
    assert.match(said, /no access for \[password\]/)
    assert.equal(saved().KTRADER_TOKEN.length, 48)
  })
})
