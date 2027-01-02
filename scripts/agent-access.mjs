#!/usr/bin/env node
/**
 * Lets agents outside of the web app reach the owner's ktrader. A person runs it on their own
 * computer, from anywhere inside their checkout: `node scripts/agent-access.mjs`.
 *
 * With `--widget` it does the same for the widgets of `apps/widget`, with a password of their
 * own: it opens the summary of the bots and nothing else, and can be replaced alone. It then
 * puts the setup code, which holds it, on the clipboard of a Mac.
 *
 * With `--mcp` it does the same for agents that come over MCP: that password opens MCP alone.
 *
 * It makes a random password, saves it in `.env.local` at the root of the checkout, puts it into
 * Parameter Store, restarts the backend's machines one after the other and asks ktrader whether
 * it works. Run again, it keeps the password it finds and does only what is missing. `--new`
 * makes a new one, and the old one stops working.
 *
 * It is never printed, and never an argument of another program, where `ps` shows it.
 * `docs/web-on-aws.md`, "Settings", says how the backend reads it.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { randomInt } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { setTimeout as wait } from "node:timers/promises"
import { parseEnv } from "node:util"

const SITE = "https://api.ktrader.app"
/** As apps/bot/deploy/aws/server.sh. */
const ACCOUNT = ["--profile", "ktrader", "--region", "us-east-2"]
/** Every parameter below it is a setting of the backend: ktrader-web.sh, `secrets`. */
const PARAMETERS = "/ktrader/web"
/** The names in terraform/live/backend/servers.tf. */
const MACHINES = "ktrader-backend-a,ktrader-backend-b"

const IS_WIDGET = process.argv.includes("--widget")
const IS_MCP = process.argv.includes("--mcp")

/**
 * `token` is the name in `.env.local`, for agents the one that apps/cli reads. `setting` is what
 * the web app calls it, and `address` one that it opens. `body` is what is sent there, if anything.
 */
const {
  token: TOKEN,
  setting: SETTING,
  address: ADDRESS,
  body: BODY,
} = IS_WIDGET
  ? {
      ...{ token: "KTRADER_WIDGET_TOKEN", setting: "KTRADER_WIDGET_TOKEN" },
      address: `${SITE}/api/bots/summary`,
    }
  : IS_MCP
    ? {
        ...{ token: "KTRADER_MCP_TOKEN", setting: "KTRADER_MCP_TOKEN" },
        address: "https://mcp.ktrader.app/mcp",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }
    : {
        ...{ token: "KTRADER_TOKEN", setting: "AGENT_ACCESS_TOKEN" },
        address: `${SITE}/api/capabilities`,
      }

/** ktrader takes a token from 32 characters on. */
const SHAPE = /^\S{32,}$/
const LENGTH = 48

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

class Problem extends Error {}

const say = (text) => console.log(text)

const randomPassword = () =>
  Array.from({ length: LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join(
    ""
  )

/** The checkout that the command was typed in. The script itself can lie somewhere else. */
function findRoot() {
  try {
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    if (existsSync(join(root, "apps/cli/bin/ktrader.mjs"))) return root
  } catch {
    // Not in a repository: the same answer as in another one.
  }
  throw new Problem(
    "Run this inside your ktrader folder: cd ~/Projects/ktrader"
  )
}

const isLineOf = (name) => (line) =>
  new RegExp(`^\\s*(export\\s+)?${name}\\s*=`).test(line)

const linesOf = (text) =>
  text === "" ? [] : text.replace(/\n$/, "").split("\n")

/** The password in `.env.local`, or a new one. Saved before the backend has it. */
function savePassword(root, isNew) {
  const path = join(root, ".env.local")
  if (
    spawnSync("git", ["check-ignore", "-q", ".env.local"], { cwd: root })
      .status !== 0
  )
    throw new Problem(
      "Git does not ignore .env.local here, so the password could be committed. Nothing was done."
    )
  const before = existsSync(path) ? readFileSync(path, "utf8") : ""
  const saved = parseEnv(before)[TOKEN] ?? ""
  const password = !isNew && SHAPE.test(saved) ? saved : randomPassword()
  if (password !== saved) {
    const lines = linesOf(before)
    const at = lines.findIndex(isLineOf(TOKEN))
    lines.splice(at === -1 ? lines.length : at, 1, `${TOKEN}=${password}`)
    writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 })
  }
  chmodSync(path, 0o600)
  return { path, password }
}

/** One command of the AWS CLI. `input` goes through a file that only this user can read. */
function aws(args, input) {
  const folder = input && mkdtempSync(join(tmpdir(), "ktrader-"))
  try {
    const sends = []
    if (folder) {
      const file = join(folder, "input.json")
      writeFileSync(file, JSON.stringify(input), { mode: 0o600 })
      sends.push("--cli-input-json", `file://${file}`)
    }
    const { error, status, stdout, stderr } = spawnSync(
      "aws",
      [...args, ...sends, ...ACCOUNT, "--output", "json", "--no-cli-pager"],
      { encoding: "utf8" }
    )
    if (error) throw new Problem("The AWS CLI is missing: brew install awscli")
    if (status === 0) return JSON.parse(stdout)
    const said = input?.Value
      ? stderr.replaceAll(input.Value, "[password]")
      : stderr
    throw new Problem(
      [
        `AWS refused: aws ${args.join(" ")}`,
        said.trim(),
        `Perhaps nobody is signed in. Run: aws login ${ACCOUNT.join(" ")}`,
      ].join("\n")
    )
  } finally {
    if (folder) rmSync(folder, { recursive: true })
  }
}

/**
 * Null when ktrader answers as it should. The load balancer takes turns, so several questions
 * reach both machines: after a run that failed only one of them may know the password.
 */
async function problemOf(password) {
  for (let asked = 0; asked < 4; asked += 1)
    try {
      const { ok, status } = await fetch(ADDRESS, {
        ...(BODY && { method: "POST", body: BODY }),
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${password}`,
          ...(BODY && { "Content-Type": "application/json" }),
        },
        redirect: "error",
      })
      if (!ok) return `ktrader answered with ${status}.`
    } catch {
      return `${new URL(ADDRESS).host} did not answer.`
    }
  return null
}

/**
 * On one machine: start again, which reads the parameters, and wait until it answers. Then as long
 * as the load balancer needs to see that, before the other machine stops: two checks, 10 s apart.
 */
const RESTART = `systemctl restart ktrader-web || exit 1
for _ in $(seq 30); do
  curl --silent --fail --max-time 5 --output /dev/null http://127.0.0.1:3000/sign-in && sleep 30 && exit 0
  sleep 2
done
exit 1`

/** One machine after the other. The second one stays as it is when the first does not come back. */
async function restartBackend() {
  const { Command: sent } = aws(["ssm", "send-command"], {
    DocumentName: "AWS-RunShellScript",
    Comment: `Read ${SETTING} again`,
    Targets: [{ Key: "tag:Name", Values: MACHINES.split(",") }],
    MaxConcurrency: "1",
    MaxErrors: "0",
    Parameters: { commands: [RESTART] },
  })
  const look = ["ssm", "list-commands", "--command-id", sent.CommandId]
  for (;;) {
    // Before the first look too: AWS can need a moment to list a command it has just taken.
    await wait(PAUSE_MS)
    const [{ Status: status } = { Status: "Pending" }] = aws(look).Commands
    if (status === "Success") return
    if (!["Pending", "InProgress"].includes(status))
      throw new Problem(
        `The backend did not restart as it should: ${status}. The password is saved and set. "When it is unwell" in terraform/live/backend/README.md says where to look. Then run this again.`
      )
  }
}

async function main(args) {
  if (
    args.some((one) => !["--new", "--widget", "--mcp"].includes(one)) ||
    (IS_WIDGET && IS_MCP)
  )
    throw new Problem(
      "Usage: node scripts/agent-access.mjs [--widget | --mcp] [--new]"
    )
  const root = findRoot()
  // Before anything is written: this fails when nobody is signed in.
  aws(["sts", "get-caller-identity"])
  const { path, password } = savePassword(root, args.includes("--new"))
  say(`The password is in ${path}`)

  if ((await problemOf(password)) === null) {
    say("ktrader already takes it. Nothing to change.")
    return finish(path, password)
  }
  aws(["ssm", "put-parameter"], {
    Name: `${PARAMETERS}/${SETTING}`,
    Value: password,
    Type: "SecureString",
    Overwrite: true,
  })
  say("The backend's settings have it. Restarting both machines, one by one.")
  await restartBackend()
  const problem = await problemOf(password)
  if (problem !== null)
    throw new Problem(
      `${problem} The password is saved and set, and the backend has restarted. Does it run a version that knows ${SETTING}?`
    )
  say("ktrader takes it.")
  finish(path, password)
}

const PAUSE_MS = Number(process.env.KTRADER_TEST_PAUSE_MS ?? 5000)

const finish = (path, password) =>
  IS_WIDGET
    ? handSetupCode(password)
    : IS_MCP
      ? tellMcp(path)
      : tellAgents(path)

/** What the app of `apps/widget` takes: `Access.init(setupCode:)` in Access.swift there reads it. */
function handSetupCode(token) {
  const code = Buffer.from(JSON.stringify({ address: SITE, token })).toString(
    "base64url"
  )
  const { error, status } = spawnSync("pbcopy", { input: code })
  if (error || status !== 0)
    throw new Problem(
      "The password works, but the setup code could not be copied. Run this again on a Mac."
    )
  say(`
The setup code is on the clipboard. Open ktrader on this Mac or on your iPhone and press
Paste. What you copy on a Mac can be pasted on an iPhone with the same Apple Account.

It shows how your bots do and can change nothing. Never paste it into a chat.`)
}

const copies = (path) =>
  `grep '^${TOKEN}=' ${path} | cut -d= -f2- | tr -d '\\n' | pbcopy`

const tellMcp = (path) =>
  say(`
Give your agent the address ${ADDRESS} and the header
  Authorization: Bearer <password>
On a Mac, this copies the password:
  ${copies(path)}

Whoever has it can start and stop the bot, with real money too. Never paste it into a chat.`)

const tellAgents = (path) =>
  say(`
On this computer:
  node --env-file=${path} apps/cli/bin/ktrader.mjs bot_status --bot paper

For cloud sessions, save a network secret for ${new URL(SITE).host} in the settings of the
cloud environment, as a bearer token. On a Mac, this copies the value:
  ${copies(path)}

Whoever has it can start and stop the bot, with real money too. Never paste it into a chat.`)

try {
  await main(process.argv.slice(2))
} catch (error) {
  if (!(error instanceof Problem)) throw error
  console.error(error.message)
  process.exitCode = 1
}
