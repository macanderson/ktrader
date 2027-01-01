#!/usr/bin/env node
/**
 * Switches the lake on, or brings it to this commit, and then tries on the server that runs every point
 * of "Done when" of the package S6 (`notes/platform/all-data/SPEC.md` in macanderson/ktrader-data).
 * One command, nothing by hand, safe to run again at any time and after it was interrupted:
 *
 *   node terraform/live/lake/up.mjs            plan, apply, install, start the loader, then every check
 *   node terraform/live/lake/up.mjs check      only the checks, on the server as it is
 *
 *   --every-day     `lake check` for every whole day since the tape began, and not for 31 December 2026 alone
 *   --hours <n>     how long to wait for the loader to come back to the first day. 48 when nothing is said
 *
 * README.md, "Switch it on", says what it needs. It prints a line for each check and ends with 0 when all
 * pass, with 1 when one failed, and with 2 when it could not get that far. It prints no row of the lake.
 *
 * It touches the root `lake` alone, and stops before a plan that deletes or replaces anything.
 * ../../run.sh runs Terraform. Commands on the server go through Systems Manager (`send-command`), so an
 * interrupted connection ends none of them. Map: 1 the tools, 2 the server, 3 switching on, 4 the checks.
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import process from "node:process"
import { setTimeout as wait } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "../../..")
const REGION = "us-east-2"
const REPOSITORY = "https://github.com/macanderson/ktrader.git"
/** The tape's first day, and the day that "Done when" names. */
const FIRST_DAY = "2026-12-30"
const THE_DAY = "2026-12-31"
/** ask.tf lets the role `judge` be taken under this name alone. */
const SESSION = "ktrader-lake-check"
const PROVIDER = "token.actions.githubusercontent.com"
/** The tests make a minute shorter. */
const MINUTE = Number(process.env.KTRADER_TEST_MINUTE_MS ?? 60_000)

class Problem extends Error {}
const say = (text) => console.log(text)

// 1 The tools -------------------------------------------------------------------------------------------

const environment = {
  ...process.env,
  AWS_REGION: REGION,
  AWS_DEFAULT_REGION: REGION,
  AWS_PAGER: "",
  // As ../../run.sh: keys in the environment need no profile.
  ...(!process.env.AWS_ACCESS_KEY_ID && {
    AWS_PROFILE: process.env.AWS_PROFILE ?? "ktrader",
  }),
}

/** Runs a program and gives back how it ended. Never throws. */
const attempt = (program, args, options = {}) => {
  const { error, status, stdout, stderr } = spawnSync(program, args, {
    encoding: "utf8",
    env: environment,
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  })
  return {
    status: error ? 127 : (status ?? 1),
    out: stdout ?? "",
    err: error ? error.message : (stderr ?? ""),
  }
}

function run(program, args, options) {
  const { status, out, err } = attempt(program, args, options)
  if (status !== 0)
    throw new Problem(
      `${program} ${args.slice(0, 3).join(" ")} ended with ${status}:\n${err.trim()}`
    )
  return out.trim()
}
const aws = (...args) =>
  JSON.parse(run("aws", [...args, "--output", "json"]) || "null")
/** Terraform in this root. What it prints goes to the screen unless somebody wants it. */
const terraform = (args, isShown = false) =>
  run("bash", [join(root, "terraform/run.sh"), "lake", ...args], {
    stdio: [
      "ignore",
      isShown ? "inherit" : "pipe",
      isShown ? "inherit" : "pipe",
    ],
  })

const TOOLS = {
  aws: ["--version"],
  "session-manager-plugin": ["--version"],
  terraform: ["version"],
  git: ["--version"],
  jq: ["--version"],
}
/** Everything that could stop it half way, before anything is made. */
function lookAtTheTools() {
  const missing = Object.entries(TOOLS)
    .filter(([tool, args]) => attempt(tool, args).status !== 0)
    .map(([tool]) => tool)
  if (missing.length > 0)
    throw new Problem(
      `Not on this computer: ${missing.join(", ")}. On a Mac: brew install awscli jq git hashicorp/tap/terraform, and brew install --cask session-manager-plugin.`
    )
  const { status, out, err } = attempt("aws", [
    "sts",
    "get-caller-identity",
    "--output",
    "json",
  ])
  if (status !== 0)
    throw new Problem(
      `Nobody is signed in to AWS: aws login --profile ktrader --region ${REGION}\n${err.trim()}`
    )
  return JSON.parse(out)
}

// 2 The server ------------------------------------------------------------------------------------------

/**
 * Runs a script as root on the server and waits for its end, up to two days. AWS keeps the first 24,000
 * characters of what it prints.
 */
async function onServer(machine, script, comment) {
  const { Command: sent } = aws(
    ...["ssm", "send-command", "--instance-ids", machine],
    ...["--document-name", "AWS-RunShellScript", "--comment", comment],
    "--parameters",
    JSON.stringify({ commands: [script], executionTimeout: ["172800"] })
  )
  for (let lost = 0; ;) {
    await wait(MINUTE / 12)
    const { status, out, err } = attempt("aws", [
      ...["ssm", "get-command-invocation", "--command-id", sent.CommandId],
      ...["--instance-id", machine, "--output", "json"],
    ])
    if (status !== 0) {
      // AWS needs a moment to know a command that it has just taken, and a line can break.
      lost += 1
      if (lost > 60)
        throw new Problem(
          `AWS does not say how the command went: ${err.trim()}`
        )
      continue
    }
    lost = 0
    const said = JSON.parse(out)
    if (
      ["Pending", "InProgress", "Delayed", "Cancelling"].includes(said.Status)
    )
      continue
    return {
      // -1: it did not run to its end, such as `TimedOut` or `Undeliverable`.
      code: said.ResponseCode,
      text:
        [said.StandardOutputContent, said.StandardErrorContent]
          .map((part) => (part ?? "").trim())
          .filter(Boolean)
          .join("\n") || said.StatusDetails,
    }
  }
}

/** A new machine answers Systems Manager after a minute or two. */
async function untilItAnswers(machine) {
  for (let waited = 0; waited < 15; waited += 1) {
    const { InstanceInformationList: found } = aws(
      ...[
        "ssm",
        "describe-instance-information",
        "--filters",
        `Key=InstanceIds,Values=${machine}`,
      ]
    )
    if (found[0]?.PingStatus === "Online") return
    await wait(MINUTE)
  }
  throw new Problem(
    `The machine ${machine} does not answer Systems Manager after 15 minutes. terraform/live/lake/README.md, "When it is unwell".`
  )
}

// 3 Switching on ----------------------------------------------------------------------------------------

/** One for the whole account, so it belongs to no root of Terraform, like the bucket of the states. */
function letGitHubIn(account) {
  const arn = `arn:aws:iam::${account}:oidc-provider/${PROVIDER}`
  const { OpenIDConnectProviderList: there } = aws(
    "iam",
    "list-open-id-connect-providers"
  )
  if (!there.some(({ Arn }) => Arn === arn)) {
    aws(
      ...[
        "iam",
        "create-open-id-connect-provider",
        "--url",
        `https://${PROVIDER}`,
      ],
      ...["--client-id-list", "sts.amazonaws.com"]
    )
    return
  }
  const { ClientIDList: known } = aws(
    ...[
      "iam",
      "get-open-id-connect-provider",
      "--open-id-connect-provider-arn",
      arn,
    ]
  )
  if (!known.includes("sts.amazonaws.com"))
    aws(
      ...[
        "iam",
        "add-client-id-to-open-id-connect-provider",
        "--client-id",
        "sts.amazonaws.com",
      ],
      ...["--open-id-connect-provider-arn", arn]
    )
}

function apply() {
  const folder = mkdtempSync(join(tmpdir(), "ktrader-lake-"))
  try {
    const plan = join(folder, "plan")
    terraform(["plan", "-input=false", `-out=${plan}`], true)
    const { resource_changes: changes = [] } = JSON.parse(
      terraform(["show", "-json", plan])
    )
    const lost = changes.filter(({ change }) =>
      change.actions.includes("delete")
    )
    if (lost.length > 0)
      throw new Problem(
        `Nothing was applied. The plan deletes or replaces: ${lost.map(({ address }) => address).join(", ")}. Somebody has to read it first: terraform/run.sh lake plan`
      )
    terraform(["apply", "-input=false", plan], true)
  } finally {
    rmSync(folder, { recursive: true })
  }
}

/**
 * The same way for a new machine and for one that runs: the commit, then its own update.sh. The first
 * boot of a new one ends first, because two installs at once would fight over dnf.
 */
const updateTo = (commit) => `set -eu
if command -v cloud-init >/dev/null; then cloud-init status --wait >/dev/null 2>&1 || true; fi
if [ ! -d /opt/ktrader/.git ]; then journalctl -u cloud-final -n 40 --no-pager; echo "The first boot fetched no program."; exit 1; fi
cd /opt/ktrader
git fetch -q --depth 1 ${REPOSITORY} ${commit}
git checkout -q --force FETCH_HEAD
bash terraform/live/lake/server/update.sh >/var/log/ktrader-lake-update.log 2>&1 || { tail -n 60 /var/log/ktrader-lake-update.log; exit 1; }
tail -n 1 /var/log/ktrader-lake-update.log`

async function switchOn(account) {
  const commit = run("git", ["-C", root, "rev-parse", "HEAD"])
  say(`The lake at ${commit}.`)
  letGitHubIn(account)
  apply()
  const machine = terraform(["output", "-raw", "machine"])
  say(
    `The machine is ${machine}. Waiting for it, installing, and starting the loader: some minutes.`
  )
  say(
    "With Parquet in the bucket and an empty disk `lake rebuild` runs first, for hours."
  )
  await untilItAnswers(machine)
  const { code, text } = await onServer(
    machine,
    updateTo(commit),
    `The lake at ${commit.slice(0, 8)}`
  )
  say(text)
  if (code !== 0 || !text.endsWith(`${commit} runs on the lake's server.`))
    throw new Problem(
      "The server is not at this commit: see above. Put it right and run this again."
    )
  return machine
}

// 4 The checks ------------------------------------------------------------------------------------------

const results = []
function result(name, isPassed, text) {
  results.push(isPassed)
  say(
    `${isPassed ? "pass" : "FAIL"}  ${name}: ${text.trim().replaceAll("\n", "\n      ")}`
  )
  return isPassed
}

/** One check of server/verify.sh. */
async function verify(machine, name, ...args) {
  const { code, text } = await onServer(
    machine,
    [
      "/usr/local/bin/ktrader-lake-verify",
      ...args.map((arg) => `'${arg}'`),
    ].join(" "),
    `The lake: ${args[0]}`
  )
  return result(name, code === 0, text)
}

/** The loader takes the newest first and then day after day, back to the tape's first. */
async function untilLoaded(machine, hours) {
  const until = Date.now() + hours * 60 * MINUTE
  for (let last = ""; ;) {
    const { code, text } = await onServer(
      machine,
      `/usr/local/bin/ktrader-lake-verify backlog ${FIRST_DAY}`,
      "The lake: backlog"
    )
    if (code !== 3)
      return result(
        "everything since 30 December 2026 is loaded",
        code === 0,
        text
      )
    if (text !== last)
      say(`      ${new Date().toISOString().slice(0, 16)}Z ${text}`)
    last = text
    if (Date.now() > until)
      return result(
        "everything since 30 December 2026 is loaded",
        false,
        `${text} ${hours} hours are over and the loader goes on. Later: node terraform/live/lake/up.mjs check`
      )
    await wait(5 * MINUTE)
  }
}

/**
 * The environment of somebody who may ask as this login and nothing more: the role of ask.tf. The
 * account's own root user can take no role. For it `aws` refuses the other login's document, so the
 * document and the login are tried all the same, and `note` says that the role was not.
 */
async function askerOf(login, { Account: account, Arn: caller }, folder) {
  if (caller.endsWith(":root")) {
    const other = login === "author" ? "judge" : "author"
    const bin = join(folder, login)
    run("mkdir", ["-p", bin])
    writeFileSync(
      join(bin, "aws"),
      `#!/bin/sh\ncase "$*" in *ktrader-lake-ask-${other}*) echo "AccessDenied: up.mjs asks as ${login} alone" >&2; exit 254 ;; esac\nexec '${run("sh", ["-c", "command -v aws"])}' "$@"\n`
    )
    chmodSync(join(bin, "aws"), 0o755)
    return {
      env: { ...environment, PATH: `${bin}:${environment.PATH}` },
      note: ` Asked with the account's root user, which can take no role: the rights of the role ktrader-lake-${login} are not tried.`,
    }
  }
  for (let tried = 1; ; tried += 1) {
    const { status, out, err } = attempt("aws", [
      ...[
        "sts",
        "assume-role",
        "--role-arn",
        `arn:aws:iam::${account}:role/ktrader-lake-${login}`,
      ],
      ...["--role-session-name", SESSION, "--output", "json"],
    ])
    if (status === 0) {
      const { Credentials: keys } = JSON.parse(out)
      const env = {
        ...environment,
        AWS_ACCESS_KEY_ID: keys.AccessKeyId,
        AWS_SECRET_ACCESS_KEY: keys.SecretAccessKey,
        AWS_SESSION_TOKEN: keys.SessionToken,
      }
      delete env.AWS_PROFILE
      return { env, note: "", isRole: true }
    }
    // A role that was just made is known everywhere after some seconds.
    if (tried === 6)
      throw new Problem(
        `The role ktrader-lake-${login} cannot be taken: ${err.trim()}`
      )
    await wait(MINUTE / 6)
  }
}

async function checkAsking(machine, caller, purpose) {
  const folder = mkdtempSync(join(tmpdir(), "ktrader-lake-ask-"))
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
  try {
    const held = {}
    for (const login of ["author", "judge"]) {
      const { env, note, isRole } = await askerOf(login, caller, folder)
      const ask = (sql) =>
        attempt(
          "bash",
          [
            join(root, "apps/lake/ask/lake"),
            "ask",
            sql,
            "--purpose",
            purpose,
            "--format",
            "TSV",
          ],
          {
            env: { ...env, LAKE_MACHINE: machine },
          }
        )
      const who = ask("SELECT currentUser()")
      // A right that was just given can be a minute on its way.
      for (let tried = 1; who.status === 2 && tried <= 6; tried += 1) {
        await wait(MINUTE / 6)
        Object.assign(who, ask("SELECT currentUser()"))
      }
      result(
        `lake ask as ${login} through Session Manager`,
        who.status === 0 && who.out.trim() === login,
        (who.status === 0 ? `the lake says ${who.out.trim()}.` : who.err) + note
      )
      const sealed = ask("SELECT count() FROM lake_sealed.trades_fast")
      result(
        `a sealed row is refused to ${login}`,
        sealed.status === 1 && sealed.err.includes("ACCESS_DENIED"),
        sealed.status === 1 && sealed.err.includes("ACCESS_DENIED")
          ? "ACCESS_DENIED."
          : `it ended with ${sealed.status}, and ACCESS_DENIED was wanted.`
      )
      const rows = ask(
        `SELECT count() FROM lake.quotes_fast WHERE _partition_id = '${yesterday.replaceAll("-", "")}'`
      )
      held[login] = rows.status === 0 ? Number(rows.out) : Number.NaN
      // Some megabytes through the session's text channel. Only their number is looked at.
      const many = ask(
        `SELECT * FROM lake.trades_fast WHERE _partition_id = '${THE_DAY.replaceAll("-", "")}' LIMIT 20000`
      )
      result(
        `a long answer reaches ${login} whole`,
        many.status === 0 && many.out.split("\n").length === 20_001,
        many.status === 0
          ? `${many.out.length} letters in ${many.out.split("\n").length - 1} rows.`
          : many.err
      )
      if (!isRole) continue
      const shell = attempt(
        "aws",
        ["ssm", "start-session", "--target", machine],
        { env }
      )
      const files = attempt(
        "aws",
        [
          "s3api",
          "list-objects-v2",
          "--bucket",
          `ktrader-lake-${caller.Account}`,
          "--max-keys",
          "1",
        ],
        { env }
      )
      result(
        `the role of ${login} gets no shell and no file of the bucket`,
        [shell, files].every(
          ({ status, err }) => status !== 0 && err.includes("AccessDenied")
        ),
        [shell, files].every(
          ({ status, err }) => status !== 0 && err.includes("AccessDenied")
        )
          ? "AWS refuses both."
          : `a shell: ${shell.err.trim() || "was given"}. The files: ${files.err.trim() || "were given"}.`
      )
    }
    result(
      "yesterday's quotes are held for author and there for judge",
      held.author === 0 && held.judge > 0,
      `author gets ${held.author} rows, judge ${held.judge}.`
    )
  } finally {
    rmSync(folder, { recursive: true })
  }
}

/** Every whole UTC day since the tape's first, the one of "Done when" first. */
function daysToCheck(isEveryDay) {
  const days = [THE_DAY]
  if (isEveryDay)
    for (let day = Date.now() - 86_400_000; ; day -= 86_400_000) {
      const name = new Date(day).toISOString().slice(0, 10)
      if (name < FIRST_DAY) break
      if (name !== THE_DAY) days.push(name)
    }
  return days
}

async function check(machine, caller, { isEveryDay, hours }) {
  const purpose = `all-data S6: the checks of up.mjs, ${new Date().toISOString().slice(0, 19)}Z`
  const sealed = aws(
    "s3api",
    "head-object",
    "--bucket",
    `ktrader-lake-${caller.Account}`,
    "--key",
    "server/sealed.tsv"
  )
  if (!sealed.ContentLength)
    throw new Problem("The bucket has an empty list of sealed series.")
  const list = attempt("aws", [
    "s3",
    "cp",
    "--only-show-errors",
    `s3://ktrader-lake-${caller.Account}/server/sealed.tsv`,
    "-",
  ])
  const hash = createHash("sha256").update(list.out).digest("hex")

  await verify(machine, "what has to run does, once", "units")
  await verify(machine, "the list of sealed series is there", "list", hash)
  await verify(machine, "no second loader, no rebuild beside it", "second")
  say(
    "      Now the loader has to come back to the first day. That takes hours the first time."
  )
  await untilLoaded(machine, hours)
  await verify(machine, "health", "health")
  say("      Now an hour of looking once a minute.")
  await verify(
    machine,
    "the newest row is under 15 minutes old for an hour on end",
    "fresh",
    60
  )
  for (const day of daysToCheck(isEveryDay))
    await verify(machine, `lake check ${day}`, "day", day)
  await verify(
    machine,
    "a query over a day of all trades within 10 seconds",
    "speed",
    THE_DAY
  )
  await verify(machine, "sealed rows lie where no reader has a right", "shut")
  await checkAsking(machine, caller, purpose)
  await verify(
    machine,
    "every read is logged and the log is in the bucket",
    "log",
    purpose
  )
  await verify(machine, `what a day takes (${THE_DAY})`, "sizes", THE_DAY)
  const failed = results.filter((isPassed) => !isPassed).length
  say(
    failed === 0
      ? `All ${results.length} checks pass. The lake is on.`
      : `${failed} of ${results.length} checks failed. The rest stands. After the cause is solved: node terraform/live/lake/up.mjs check`
  )
  return failed === 0 ? 0 : 1
}

async function main(args) {
  const hoursAt = args.indexOf("--hours")
  const hours = hoursAt === -1 ? 48 : Number(args[hoursAt + 1])
  const rest = hoursAt === -1 ? args : args.toSpliced(hoursAt, 2)
  if (
    !(hours >= 0) ||
    rest.some((one) => !["check", "--every-day"].includes(one))
  )
    throw new Problem(
      "node terraform/live/lake/up.mjs [check] [--every-day] [--hours <number>]"
    )
  const caller = lookAtTheTools()
  const machine = rest.includes("check")
    ? terraform(["output", "-raw", "machine"])
    : await switchOn(caller.Account)
  return check(machine, caller, {
    isEveryDay: rest.includes("--every-day"),
    hours,
  })
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  if (!(error instanceof Problem)) throw error
  console.error(error.message)
  process.exitCode = 2
}
