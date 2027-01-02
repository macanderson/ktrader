// The one command of ../README.md, "Switch it on", without AWS and without Terraform: made-up programs of
// those names, and the real ../up.mjs, ../before.sh, ../../../run.sh and apps/lake/ask/lake. What the checks
// find on a server that runs is tried by boot.sh.
//
//   node --test terraform/live/lake/tests/up.test.mjs
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import process from "node:process"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const repository = join(here, "../../../..")
const world = mkdtempSync(join(tmpdir(), "ktrader-up-"))
after(() => rmSync(world, { recursive: true, force: true }))

const LIST =
  "series\tfrom\topens_when\tsource\nKXFORTESTS15M\t2028-03-01T00:00:00Z\ta made-up test has run\ta made-up plan\n"

const git = (folder, ...args) => {
  const { status, stdout, stderr } = spawnSync(
    "git",
    [
      ...["-C", folder, "-c", "user.name=up", "-c", "user.email=up@invalid"],
      ...args,
    ],
    { encoding: "utf8" }
  )
  assert.equal(status, 0, stderr)
  return stdout.trim()
}

// Two repositories that stand for the ones on GitHub, and beside each other a checkout of both.
const github = join(world, "github")
const checkout = join(world, "home/ktrader")
const data = join(world, "home/ktrader-data")
mkdirSync(join(github, "ktrader/terraform/live"), { recursive: true })
for (const path of ["terraform/run.sh", "apps/lake/ask"])
  cpSync(join(repository, path), join(github, "ktrader", path), {
    recursive: true,
  })
cpSync(here + "/..", join(github, "ktrader/terraform/live/lake"), {
  recursive: true,
  filter: (path) => !path.includes(".terraform/"),
})
mkdirSync(join(github, "ktrader-data/notes/platform/all-data"), {
  recursive: true,
})
writeFileSync(
  join(github, "ktrader-data/notes/platform/all-data/sealed.tsv"),
  LIST
)
for (const name of ["ktrader", "ktrader-data"]) {
  const folder = join(github, name)
  git(folder, "init", "--quiet", "--initial-branch", "main")
  git(folder, "add", "--all")
  git(folder, "commit", "--quiet", "--message", "made up")
}
mkdirSync(join(world, "home"))
git(world, "clone", "--quiet", join(github, "ktrader"), checkout)
git(world, "clone", "--quiet", join(github, "ktrader-data"), data)
const commit = git(checkout, "rev-parse", "HEAD")
writeFileSync(
  join(world, "gitconfig"),
  `[url "file://${github}/ktrader"]\n\tinsteadOf = https://github.com/macanderson/ktrader.git\n[url "file://${github}/ktrader-data"]\n\tinsteadOf = https://github.com/macanderson/ktrader-data.git\n`
)

// The programs. MADE_UP_* says what goes another way than it should.
const bin = join(world, "bin")
mkdirSync(bin)
const program = (name, text) =>
  writeFileSync(join(bin, name), text, { mode: 0o755 })
program("session-manager-plugin", "#!/bin/sh\n")
program(
  "terraform",
  `#!/usr/bin/env node
const { appendFileSync } = require("node:fs")
const env = process.env
const args = process.argv.slice(2)
appendFileSync(env.MADE_UP_CALLS, "terraform " + args.join(" ") + "\\n")
if (args[0] === "plan") appendFileSync(env.MADE_UP_CALLS, "commit " + env.TF_VAR_commit + " sealed " + env.TF_VAR_sealed + "\\n")
if (args[0] === "show") console.log(JSON.stringify({ resource_changes: [
  { address: "aws_iam_role.ask", change: { actions: ["create"] } },
  { address: "aws_instance.lake", change: { actions: env.MADE_UP_REPLACE ? ["delete", "create"] : ["no-op"] } },
] }))
if (args[0] === "output") process.stdout.write("i-0123456789abcdef0")
`
)
program(
  "aws",
  `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs")
const { gzipSync } = require("node:zlib")
const env = process.env
const args = process.argv.slice(2)
const line = args.join(" ")
if (args[0] === "--version") process.exit(0)
const option = (name) => args[args.indexOf(name) + 1]
const say = (value) => console.log(JSON.stringify(value))
const refuse = (text) => { console.error("An error occurred (" + text + ")"); process.exit(254) }
const call = args.slice(0, 2).join(" ")
appendFileSync(env.MADE_UP_CALLS, "aws " + call + "\\n")
const role = (env.AWS_SESSION_TOKEN ?? "").replace("made-up-", "")
if (call === "sts get-caller-identity") {
  if (args.includes("text")) console.log("123456789012")
  else say({ Account: "123456789012", Arn: "arn:aws:iam::123456789012:" + (env.MADE_UP_ROOT ? "root" : "user/made-up") })
} else if (call === "sts assume-role") {
  if (option("--role-session-name") !== "ktrader-lake-check") refuse("AccessDenied")
  const login = option("--role-arn").split("ktrader-lake-")[1]
  say({ Credentials: { AccessKeyId: "a", SecretAccessKey: "s", SessionToken: "made-up-" + login } })
} else if (call === "iam list-open-id-connect-providers") say({ OpenIDConnectProviderList: [] })
else if (call === "iam create-open-id-connect-provider") say({})
else if (call === "ssm get-parameters" || call === "sns list-topics") console.log("arn:aws:sns:us-east-2:123456789012:alarms")
else if (call === "s3api head-bucket") process.exit(0)
else if (call === "s3api head-object") say({ ContentLength: 200 })
else if (call === "s3 cp") process.stdout.write("the list")
else if (call === "s3api list-objects-v2") role ? refuse("AccessDenied") : say({})
else if (call === "ssm describe-instance-information") say({ InstanceInformationList: [{ PingStatus: "Online" }] })
else if (call === "ssm send-command") {
  const script = JSON.parse(option("--parameters")).commands[0]
  writeFileSync(env.MADE_UP_STATE, script)
  appendFileSync(env.MADE_UP_CALLS, "sent " + script.split("\\n").join(" ; ") + "\\n")
  say({ Command: { CommandId: "made-up" } })
} else if (call === "ssm get-command-invocation") {
  const script = readFileSync(env.MADE_UP_STATE, "utf8")
  const check = /ktrader-lake-verify '?([a-z]+)/.exec(script)?.[1]
  const waits = check === "backlog" && !existsSync(env.MADE_UP_STATE + ".waited")
  if (waits) writeFileSync(env.MADE_UP_STATE + ".waited", "")
  const fails = check !== undefined && check === env.MADE_UP_FAILS
  say({ Status: fails || waits ? "Failed" : "Success", ResponseCode: waits ? 3 : fails ? 1 : 0,
    StandardOutputContent: check ? "the server's words on " + check : /fetch -q --depth 1 \\S+ (\\S+)/.exec(script)[1] + " runs on the lake's server.", StandardErrorContent: "" })
} else if (call === "ssm start-session") {
  const login = args.includes("--document-name") ? option("--document-name").replace("ktrader-lake-ask-", "") : ""
  if (role && login !== role) refuse("AccessDeniedException")
  const sql = Buffer.from(JSON.parse(option("--parameters")).request[0].split(".")[1], "base64").toString()
  let status = 0, answer = ""
  if (sql.includes("currentUser")) answer = login + "\\n"
  else if (sql.includes("lake_sealed")) env.MADE_UP_OPEN ? (answer = "5\\n") : ((status = 1), (answer = "Code: 497. (ACCESS_DENIED)"))
  else if (sql.includes("quotes_fast")) answer = (login === "judge" ? "7" : "0") + "\\n"
  else answer = "a\\tb\\n".repeat(20000)
  console.log("\\r\\n-----BEGIN LAKE ANSWER-----\\r\\nstatus " + status + "\\r\\n" + gzipSync(answer).toString("base64") + "\\r\\n-----END LAKE ANSWER-----\\r")
} else refuse("made up: " + line)
`
)

let runs = 0
function up(args, more = {}) {
  runs += 1
  const calls = join(world, `calls-${runs}`)
  writeFileSync(calls, "")
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(checkout, "terraform/live/lake/up.mjs"), ...args],
    {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: join(world, "home"),
        GIT_CONFIG_GLOBAL: join(world, "gitconfig"),
        AWS_ACCESS_KEY_ID: "made-up",
        AWS_SECRET_ACCESS_KEY: "made-up",
        KTRADER_TEST_MINUTE_MS: "12",
        MADE_UP_CALLS: calls,
        MADE_UP_STATE: join(world, `state-${runs}`),
        ...more,
      },
    }
  )
  return {
    status,
    out: stdout,
    err: stderr,
    calls: readFileSync(calls, "utf8"),
  }
}

test("one command applies, installs, starts and checks, and says pass for each", () => {
  const { status, out, err, calls } = up([])
  assert.equal(status, 0, out + err)
  assert.doesNotMatch(out, /FAIL/)
  assert.match(out, /All \d+ checks pass\. The lake is on\.\n$/)
  const order = [
    "aws iam create-open-id-connect-provider",
    "terraform plan",
    "terraform show",
    "terraform apply",
    "aws ssm describe-instance-information",
    "server/update.sh",
    ...["units", "list", "second", "backlog", "health", "fresh"].map(
      (check) => `sent /usr/local/bin/ktrader-lake-verify '?${check}`
    ),
    "verify 'day' '2026-12-31'",
    ...["speed", "shut"].map((check) => `verify '${check}`),
    "aws sts assume-role",
    "aws ssm start-session",
    "verify 'log'",
    "verify 'sizes'",
  ]
  const at = order.map((step) => calls.search(new RegExp(step)))
  assert.ok(
    !at.includes(-1),
    `${order[at.indexOf(-1)]} was not done:\n${calls}`
  )
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
    calls
  )
  // The plan that somebody was shown is the plan that is applied.
  const [, plan] = /terraform plan .*-out=(\S+)/.exec(calls)
  assert.match(calls, new RegExp(`terraform apply -input=false ${plan}\n`))
})

test("the plan gets this commit and the list, and no line of the list is shown", () => {
  const { out, err, calls } = up([])
  const [, applied, list] = /commit (\S+) sealed (\S+)/.exec(calls)
  assert.equal(applied, commit)
  assert.equal(readFileSync(list, "utf8"), LIST)
  assert.equal(statSync(list).mode & 0o077, 0, "only its owner may read it")
  assert.ok(!list.startsWith(checkout), "never inside the public repository")
  assert.doesNotMatch(out + err + calls, /KXFORTESTS/)
})

test("a check that fails is named, the others still run, and it ends with 1", () => {
  const { status, out } = up(["check"], { MADE_UP_FAILS: "speed" })
  assert.equal(status, 1)
  assert.match(
    out,
    /FAIL {2}a query over a day of all trades within 10 seconds: the server's words on speed/
  )
  assert.match(out, /pass {2}lake ask as judge through Session Manager/)
  assert.match(out, /\n1 of \d+ checks failed/)
})

test("a sealed row that is given out fails the check", () => {
  const { status, out } = up(["check"], { MADE_UP_OPEN: "1" })
  assert.equal(status, 1)
  assert.match(out, /FAIL {2}a sealed row is refused to author/)
  assert.match(out, /FAIL {2}a sealed row is refused to judge/)
})

test("`check` applies nothing, and --every-day asks for the tape's first day too", () => {
  const { status, calls } = up(["check", "--every-day"])
  assert.equal(status, 0)
  assert.doesNotMatch(calls, /terraform (plan|apply)|update\.sh|create-open-id/)
  assert.match(calls, /'day' '2026-12-30'/)
})

test("the account's root user can take no role: the documents are tried, and it says what was not", () => {
  const { status, out, calls } = up(["check"], { MADE_UP_ROOT: "1" })
  assert.equal(status, 0, out)
  assert.doesNotMatch(calls, /assume-role/)
  assert.match(
    out,
    /pass {2}lake ask as judge .*the rights of the role ktrader-lake-judge are not tried/
  )
})

test("a plan that deletes or replaces something is not applied", () => {
  const { status, err, calls } = up([], { MADE_UP_REPLACE: "1" })
  assert.equal(status, 2)
  assert.match(
    err,
    /Nothing was applied\. The plan deletes or replaces: aws_instance\.lake/
  )
  assert.doesNotMatch(calls, /terraform apply/)
})

test("a wrong word is refused before anything is asked", () => {
  const { status, calls } = up(["--force"])
  assert.equal(status, 2)
  assert.equal(calls, "")
})

const stopsBeforeThePlan = (pattern, more) => {
  const { status, out, err, calls } = up([], more)
  assert.equal(status, 2)
  assert.match(out + err, pattern)
  assert.doesNotMatch(calls, /terraform (plan|apply)/)
}

test("what is not on main is not applied", () => {
  const readme = join(checkout, "terraform/live/lake/README.md")
  const before = readFileSync(readme)
  writeFileSync(readme, "changed")
  stopsBeforeThePlan(/changes here that are not on main/)
  git(checkout, "commit", "--quiet", "--all", "--message", "not on main")
  stopsBeforeThePlan(/no commit of main/)
  git(checkout, "reset", "--quiet", "--hard", commit)
  assert.deepEqual(readFileSync(readme), before)
})

test("the list comes from main of GitHub, not from the checkout, and a wrong one stops everything", () => {
  const file = join(github, "ktrader-data/notes/platform/all-data/sealed.tsv")
  const say = (text) => {
    writeFileSync(file, text)
    git(join(github, "ktrader-data"), "commit", "--quiet", "--all", "-m", "x")
  }
  say(`${LIST}KXMORETESTS\t2028-03-01T00:00:00Z\ta test\ta plan\n`)
  const { calls } = up([])
  const [, list] = /sealed (\S+)/.exec(calls)
  assert.match(readFileSync(list, "utf8"), /KXMORETESTS/)
  say(`${LIST}KXSECRET without tabs\n`)
  stopsBeforeThePlan(/is no list: line 3 is no series(?![\s\S]*KXSECRET)/)
  say(
    readFileSync(join(repository, "apps/lake/ask/made-up-sealed.tsv"), "utf8")
  )
  stopsBeforeThePlan(/is a made-up list, for tests only/)
  say(LIST)
  stopsBeforeThePlan(/KTRADER_DATA names no folder/, {
    KTRADER_DATA: join(world, "nowhere"),
  })
  // Without a checkout beside this one it is fetched for the moment.
  rmSync(data, { recursive: true })
  assert.match(up([]).calls, /terraform apply/)
})
