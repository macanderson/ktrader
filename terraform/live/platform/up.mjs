#!/usr/bin/env node
/**
 * Brings the two recorders to the version of tape.tf, one after the other, so that one of them records at every
 * moment. What the one misses meanwhile the lake takes from the other (`apps/lake/fill.go`).
 *
 *   node terraform/live/platform/up.mjs        how both are, and what an upgrade would change. Changes nothing
 *   node terraform/live/platform/up.mjs go     the upgrade. About three hours, safe to run again at any time
 *
 * For each machine in turn:
 *   1 the other one has to be well and hold every book (`/health/whole`), or nothing is touched;
 *   2 the plan may replace this machine alone, or nothing is touched;
 *   3 its recorders are stopped and send what they have. Files that stay behind start them again, and it ends;
 *   4 the machine is made anew, and nothing goes on before it holds every book too: about 85 minutes, because
 *     Kalshi lists its combos that slowly.
 * Then the rest of this root (alarms, rights, the class of old files), in which no machine may change.
 *
 * It ends with 0 when both run the version, and with 1 when it stopped: the text says at which machine and why. It
 * costs nothing by itself, but `go` replaces servers: whoever runs it needs the owner's yes for the plan it shows.
 * ../../run.sh runs Terraform. Commands on a machine go through Systems Manager.
 */
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import process from "node:process"
import { setTimeout as wait } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const REGION = "us-east-2"
const NODES = ["a", "b"]
/** The tests make a minute shorter. */
const MINUTE = Number(process.env.KTRADER_TEST_MINUTE_MS ?? 60_000)
/** A start needs about 85 minutes until it holds every book, and the boot some more. */
const PATIENCE = 180
const addressOf = (node) => `aws_instance.tape["${node}"]`

class Problem extends Error {}
const say = (text) => console.log(text)

function run(program, args, options = {}) {
  const { error, status, stdout, stderr } = spawnSync(program, args, {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      AWS_REGION: REGION,
      AWS_DEFAULT_REGION: REGION,
      AWS_PAGER: "",
      // As ../../run.sh: keys in the environment need no profile.
      ...(!process.env.AWS_ACCESS_KEY_ID && {
        AWS_PROFILE: process.env.AWS_PROFILE ?? "ktrader",
      }),
    },
    ...options,
  })
  if (error || status !== 0)
    throw new Problem(
      `${program} ${args.slice(0, 3).join(" ")} did not work: ${error?.message ?? (stderr ?? "").trim()}`
    )
  return (stdout ?? "").trim()
}
const aws = (...args) =>
  JSON.parse(run("aws", [...args, "--output", "json"]) || "null")
const terraform = (args, isShown = false) =>
  run("bash", [join(here, "../../run.sh"), "platform", ...args], {
    stdio: [
      "ignore",
      isShown ? "inherit" : "pipe",
      isShown ? "inherit" : "pipe",
    ],
  })

/** The machine of this name as `{ id, state }`, or undefined. One that is stopped may have files that it never sent. */
function machineOf(node) {
  const { Reservations: found } = aws(
    "ec2",
    "describe-instances",
    "--filters",
    `Name=tag:Name,Values=ktrader-tape-${node}`,
    "Name=instance-state-name,Values=pending,running,stopping,stopped"
  )
  const all = found.flatMap(({ Instances }) =>
    Instances.map(({ InstanceId, State }) => ({
      id: InstanceId,
      state: State.Name,
    }))
  )
  if (all.length > 1)
    throw new Problem(
      `Two machines are called ktrader-tape-${node}: ${all.map(({ id }) => id).join(", ")}`
    )
  return all[0]
}

/** What a script prints on a machine. Undefined while the machine does not answer. */
async function onMachine(machine, script, comment) {
  let sent
  try {
    sent = aws(
      ...["ssm", "send-command", "--instance-ids", machine],
      ...["--document-name", "AWS-RunShellScript", "--comment", comment],
      "--parameters",
      JSON.stringify({ commands: [script], executionTimeout: ["600"] })
    )
  } catch {
    // A new machine is unknown to Systems Manager for a minute or two.
    return undefined
  }
  for (let asked = 0; asked < 130; asked += 1) {
    await wait(MINUTE / 12)
    let said
    try {
      said = aws(
        ...["ssm", "get-command-invocation"],
        ...["--command-id", sent.Command.CommandId, "--instance-id", machine]
      )
    } catch {
      continue
    }
    if (said.Status === "Success") return said.StandardOutputContent
    if (!["Pending", "InProgress", "Delayed"].includes(said.Status))
      return undefined
  }
  return undefined
}

/**
 * One line for the version, then one for each recorder: name, its pages `/health` and `/health/whole`, and how many
 * seconds it runs.
 */
const LOOK = `echo "commit $(git -C /opt/ktrader rev-parse HEAD 2>/dev/null)"
for one in ktrader-tape:8788 ktrader-coins:8789; do
  name=\${one%:*}
  systemctl cat "$name" >/dev/null 2>&1 || continue
  page() { curl -s -m 20 -o /dev/null -w '%{http_code}' "http://127.0.0.1:\${one#*:}$1" || true; }
  process=$(systemctl show -p MainPID --value "$name")
  echo "$name $(page /health) $(page /health/whole) $(ps -o etimes= -p "$process" 2>/dev/null | tr -d ' ')"
done`

/**
 * How a machine is. `isWhole`: each recorder is well and holds every book. Another version than that of tape.tf can be
 * from before the page /health/whole. It answers 404, and then three hours without a restart have to do.
 */
async function look(node, commit) {
  const { id: machine, state } = machineOf(node) ?? {}
  if (!machine)
    return {
      isWhole: false,
      text: "no machine of this name is there",
      lines: 0,
    }
  if (state !== "running")
    return { machine, state, isWhole: false, text: `it is ${state}`, lines: 0 }
  const said = await onMachine(machine, LOOK, `Recorder ${node}: how it is`)
  if (said === undefined)
    return {
      ...{ machine, state, isWhole: false, lines: 0 },
      text: "it does not answer",
    }
  const [first = "", ...recorders] = said.trim().split("\n")
  const runs = first.replace("commit ", "")
  const parts = recorders.map((line) => {
    const [name, health, whole, seconds] = line.split(" ")
    const isWhole =
      health === "200" &&
      (whole === "200" ||
        (whole === "404" && runs !== commit && Number(seconds) > 10_800))
    const text = isWhole
      ? "well, with every book"
      : health === "200"
        ? "well, but it does not hold every book yet"
        : `NOT WELL (${health})`
    return { name, isWhole, text }
  })
  return {
    machine,
    state,
    commit: runs,
    lines: parts.length,
    isWhole: parts.length > 0 && parts.every((part) => part.isWhole),
    text:
      parts.map(({ name, text }) => `${name} is ${text}`).join("; ") ||
      "no recorder is installed",
  }
}

/** The changes of a plan, as [address, actions]. */
function planned(file, ...targets) {
  terraform([
    "plan",
    "-input=false",
    `-out=${file}`,
    ...targets.map((address) => `-target=${address}`),
  ])
  const { resource_changes: changes = [] } = JSON.parse(
    terraform(["show", "-json", file])
  )
  return changes
    .map(({ address, change }) => [address, change.actions])
    .filter(([, actions]) => !["no-op", "read"].includes(actions.join()))
}
const isMachine = ([address]) => address.startsWith("aws_instance.")
const isLoss = ([, actions]) => actions.includes("delete")
const told = (changes) =>
  changes.map(([address, actions]) => `${actions.join("+")} ${address}`)

/** Stops what may not be in a plan. `node`: the machine that may be made anew, or none. */
function refuse(changes, node) {
  const wrong = changes.filter(
    (change) =>
      (isMachine(change) || isLoss(change)) && change[0] !== addressOf(node)
  )
  if (wrong.length > 0)
    throw new Problem(
      `Nothing was applied. The plan changes more than it may: ${told(wrong).join(", ")}. Read it: terraform/run.sh plan`
    )
}

const STOP = `systemctl stop ktrader-tape-heartbeat.timer ktrader-coins-heartbeat.timer 2>/dev/null || true
systemctl stop ktrader-tape
if systemctl cat ktrader-coins >/dev/null 2>&1; then systemctl stop ktrader-coins; fi
echo "left $(find /var/lib/ktrader-tape/files /var/lib/ktrader-coins/files -type f -size +0 2>/dev/null | wc -l)"`
const START = `systemctl start ktrader-tape ktrader-tape-heartbeat.timer
if systemctl cat ktrader-coins >/dev/null 2>&1; then systemctl start ktrader-coins ktrader-coins-heartbeat.timer; fi`

async function renew(node, commit, folder) {
  const other = NODES.find((name) => name !== node)
  const plan = join(folder, `plan-${node}`)
  const changes = planned(
    plan,
    addressOf(node),
    `aws_cloudwatch_metric_alarm.coins_silent["${node}"]`,
    `aws_cloudwatch_metric_alarm.coins_incomplete["${node}"]`
  )
  refuse(changes, node)
  const before = await look(node, commit)
  if (!changes.some(isMachine)) {
    say(`${node}: runs this version already.`)
  } else {
    if (before.machine && before.state !== "running")
      throw new Problem(
        `Recorder ${node} was not replaced: it is ${before.state}, and its disk may hold files that are not in the bucket. Start it first: aws ec2 start-instances --instance-ids ${before.machine}`
      )
    const spare = await look(other, commit)
    if (!spare.isWhole)
      throw new Problem(
        `Recorder ${node} was not touched, because ${other} cannot stand in for it: ${spare.text}.`
      )
    if (before.machine) {
      const stopped = await onMachine(
        before.machine,
        STOP,
        `Recorder ${node}: stop and send everything`
      )
      const left = /^left (\d+)$/m.exec(stopped ?? "")?.[1]
      if (left !== "0") {
        await onMachine(before.machine, START, `Recorder ${node}: start again`)
        throw new Problem(
          `Recorder ${node} was not replaced and was started again: ${left === undefined ? "it did not say what it still has" : `${left} files are not in the bucket yet`}. Run this again later. A machine that is broken: "When a recorder is silent" in terraform/README.md.`
        )
      }
    }
    say(
      `${node}: everything is sent. Making it anew while ${other} records: ${told(changes).join(", ")}`
    )
    try {
      terraform(["apply", "-input=false", plan], true)
    } catch (error) {
      const now = machineOf(node)
      if (!now || now.id !== before.machine || now.state !== "running")
        throw error
      await onMachine(now.id, START, `Recorder ${node}: start again`)
      throw new Problem(
        `Terraform did not replace recorder ${node}: see above. It was started again. Put it right and run this again.`
      )
    }
  }
  let last = ""
  for (let waited = 0; waited <= PATIENCE; waited += 5) {
    const now = await look(node, commit)
    // A first boot installs one recorder after the other, and both have to be there.
    if (now.isWhole && now.lines === 2 && now.commit === commit) {
      say(`${node}: ${now.text}.`)
      return
    }
    const text =
      now.commit && now.commit !== commit
        ? `it runs ${now.commit.slice(0, 8)}`
        : now.text
    if (text !== last)
      say(`${node}: ${new Date().toISOString().slice(11, 16)}Z ${text}`)
    last = text
    await wait(5 * MINUTE)
  }
  throw new Problem(
    `Recorder ${node} does not hold every book after ${PATIENCE / 60} hours: ${last}. ${node === NODES[0] ? `${other} was not touched and records. ` : ""}See "When a recorder is silent" in terraform/README.md, then run this again.`
  )
}

async function main() {
  const [mode = "", ...rest] = process.argv.slice(2)
  if (rest.length > 0 || !["", "go"].includes(mode))
    throw new Problem("Usage: node terraform/live/platform/up.mjs [go]")
  const commit = /^ {2}commit = "([0-9a-f]{40})"$/m.exec(
    readFileSync(join(here, "tape.tf"), "utf8")
  )?.[1]
  if (!commit) throw new Problem("tape.tf names no commit.")
  say(`The version of tape.tf: ${commit}`)
  const folder = mkdtempSync(join(tmpdir(), "ktrader-recorders-"))
  try {
    if (mode === "") {
      for (const node of NODES) {
        const { text, commit: runs } = await look(node, commit)
        say(`${node}: ${text}. It runs ${runs || "an unknown version"}.`)
      }
      const changes = planned(join(folder, "plan"))
      say(
        changes.length === 0
          ? "Nothing would change."
          : `An upgrade would change:\n  ${told(changes).join("\n  ")}`
      )
      return
    }
    for (const node of NODES) await renew(node, commit, folder)
    const plan = join(folder, "rest")
    const changes = planned(plan)
    refuse(changes)
    if (changes.length > 0) terraform(["apply", "-input=false", plan], true)
    say("Both recorders run this version and hold every book.")
  } finally {
    rmSync(folder, { recursive: true })
  }
}

try {
  await main()
} catch (error) {
  if (!(error instanceof Problem)) throw error
  console.error(error.message)
  process.exitCode = 1
}
