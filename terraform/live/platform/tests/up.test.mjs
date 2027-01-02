// The upgrade of ../up.mjs without AWS and without Terraform: made-up programs of those names over one file of state,
// and the real ../up.mjs and ../../../run.sh.
//
//   node --test terraform/live/platform/tests/up.test.mjs
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import process from "node:process"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const world = mkdtempSync(join(tmpdir(), "ktrader-up-"))
after(() => rmSync(world, { recursive: true, force: true }))
const NEW = /^ {2}commit = "([0-9a-f]{40})"$/m.exec(
  readFileSync(join(here, "../tape.tf"), "utf8")
)[1]
const OLD = "0".repeat(40)

const bin = join(world, "bin")
mkdirSync(bin)
const program = (name, text) =>
  writeFileSync(
    join(bin, name),
    `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs")
const args = process.argv.slice(2)
const state = JSON.parse(readFileSync(process.env.STATE, "utf8"))
const keep = () => writeFileSync(process.env.STATE, JSON.stringify(state))
const note = (text) => { state.calls.push(text); keep() }
const say = (value) => console.log(JSON.stringify(value))
${text}`,
    { mode: 0o755 }
  )
program(
  "terraform",
  `if (args[0] === "plan") {
  const only = args.filter((arg) => arg.startsWith("-target=")).map((arg) => /"(.)"/.exec(arg)[1])
  const change = (address, ...actions) => ({ address, change: { actions } })
  const plan = ["a", "b"].filter((node) => (only.length === 0 || only.includes(node)) && state[node].commit !== "${NEW}")
    .map((node) => change('aws_instance.tape["' + node + '"]', "delete", "create"))
  if (only.length === 0 && !state.alarms) plan.push(change("aws_cloudwatch_metric_alarm.coins_silent[0]", "create"))
  if (state.both) plan.push(change('aws_instance.tape["b"]', "delete", "create"))
  if (state.loses) plan.push(change("aws_s3_bucket.tape", "delete"))
  writeFileSync(args.find((arg) => arg.startsWith("-out=")).slice(5), JSON.stringify({ resource_changes: plan }))
}
if (args[0] === "show") {
  const text = readFileSync(args[2], "utf8")
  // As Terraform says it to a person, which run.sh reads.
  if (args[1] === "-no-color") for (const { address } of JSON.parse(text).resource_changes) console.log("  # " + address + " must be replaced")
  else console.log(text)
}
if (args[0] === "apply" && state.applyFails) { console.error("made up: the state is locked"); process.exit(1) }
if (args[0] === "apply" && !args[2]?.startsWith("-")) {
  for (const { address } of JSON.parse(readFileSync(args[2], "utf8")).resource_changes) {
    const node = /^aws_instance.*"(.)"/.exec(address)?.[1]
    if (node) Object.assign(state[node], { commit: "${NEW}", looks: 0, left: 0, isStopped: false })
    else state.alarms = true
    note("apply " + address)
  }
}`
)
program(
  "aws",
  `const call = args.slice(0, 2).join(" ")
const option = (name) => args[args.indexOf(name) + 1]
if (call === "sts get-caller-identity") console.log("123456789012")
else if (call === "ssm get-parameters") console.log("arn:aws:sns:us-east-2:123456789012:alarms")
else if (call === "ec2 describe-instances") {
  const node = args.join(" ").match(/ktrader-tape-(.)/)[1]
  say({ Reservations: state[node].isGone ? [] : [{ Instances: [{ InstanceId: "i-" + node, State: { Name: state[node].power ?? "running" } }] }] })
} else if (call === "ssm send-command") {
  const node = option("--instance-ids").slice(2)
  const me = state[node]
  const script = JSON.parse(option("--parameters")).commands[0]
  if (script.includes("systemctl stop")) {
    me.isStopped = true
    note("stop " + node)
    state.said = me.isMute ? "" : "left " + (me.left ?? 0) + "\\n"
  } else if (script.includes("systemctl start")) {
    me.isStopped = false
    note("start " + node)
    state.said = ""
  } else {
    me.looks = (me.looks ?? 9) + 1
    // After a start it answers at once and holds every book on the third look.
    const health = me.isStopped || me.isIll ? 503 : 200
    const isNew = me.commit === "${NEW}"
    const whole = isNew ? (me.hasNoPage ? 404 : health === 200 && me.looks > 2 && !me.isNeverWhole ? 200 : 503) : 404
    const line = (name) => name + " " + health + " " + whole + " " + (me.seconds ?? 90000)
    state.said = ["commit " + me.commit, line("ktrader-tape"), ...(isNew ? [line("ktrader-coins")] : [])].join("\\n")
  }
  keep()
  say({ Command: { CommandId: "made-up" } })
} else if (call === "ssm get-command-invocation") say({ Status: "Success", StandardOutputContent: state.said })
else if (call !== "s3api head-bucket") { console.error("nobody made up: " + call); process.exit(1) }`
)

/** One run over this state, and what it did in order. */
function up(mode, state = {}) {
  const file = join(world, "state.json")
  writeFileSync(
    file,
    JSON.stringify({
      calls: [],
      ...state,
      a: { commit: OLD, ...state.a },
      b: { commit: OLD, ...state.b },
    })
  )
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(here, "../up.mjs"), ...mode],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        STATE: file,
        KTRADER_TEST_MINUTE_MS: "1",
        AWS_ACCESS_KEY_ID: "made-up",
        AWS_SECRET_ACCESS_KEY: "made-up",
      },
    }
  )
  assert.ok(existsSync(file))
  return {
    status,
    said: stdout + stderr,
    calls: JSON.parse(readFileSync(file, "utf8")).calls,
  }
}
const A = 'apply aws_instance.tape["a"]'
const B = 'apply aws_instance.tape["b"]'
const REST = "apply aws_cloudwatch_metric_alarm.coins_silent[0]"

test("one after the other, and the second only when the first holds every book", () => {
  const { status, said, calls } = up(["go"])
  assert.equal(status, 0, said)
  assert.deepEqual(calls, ["stop a", A, "stop b", B, REST])
  assert.match(said, /a: .*does not hold every book yet/)
})

test("a page that the new version lacks is not taken for an old one", () => {
  const { status, calls } = up(["go"], { a: { hasNoPage: true } })
  assert.equal(status, 1)
  assert.deepEqual(calls, ["stop a", A])
})

test("a machine that is stopped may have files: it is not replaced", () => {
  const { status, said, calls } = up(["go"], { a: { power: "stopped" } })
  assert.equal(status, 1)
  assert.deepEqual(calls, [])
  assert.match(said, /Start it first: aws ec2 start-instances/)
})

test("when Terraform fails before it replaced the machine, that one records again", () => {
  const { status, said, calls } = up(["go"], { applyFails: true })
  assert.equal(status, 1)
  assert.deepEqual(calls, ["stop a", "start a"])
  assert.match(said, /It was started again/)
})

test("without `go` it says how both are and what would change, and changes nothing", () => {
  const { status, said, calls } = up([])
  assert.equal(status, 0, said)
  assert.deepEqual(calls, [])
  assert.match(said, /a: ktrader-tape is well, with every book\. It runs 0{40}/)
  assert.match(said, /delete\+create aws_instance\.tape\["b"\]/)
})

for (const [name, b] of [
  ["is not well", { isIll: true }],
  ["has just started", { seconds: 600 }],
  ["is gone", { isGone: true }],
  ["has the version and lacks books", { commit: NEW, isNeverWhole: true }],
])
  test(`the first is not touched while the second ${name}`, () => {
    const { status, said, calls } = up(["go"], { b })
    assert.equal(status, 1)
    assert.deepEqual(calls, [])
    assert.match(said, /Recorder a was not touched, because b cannot stand in/)
  })

test("the second is not touched when the first does not come back whole", () => {
  const { status, said, calls } = up(["go"], { a: { isNeverWhole: true } })
  assert.equal(status, 1)
  assert.deepEqual(calls, ["stop a", A])
  assert.match(said, /b was not touched and records/)
})

for (const [name, a] of [
  ["files that are not sent", { left: 3 }],
  ["a machine that says nothing", { isMute: true }],
])
  test(`${name}: it records again and is not replaced`, () => {
    const { status, said, calls } = up(["go"], { a })
    assert.equal(status, 1)
    assert.deepEqual(calls, ["stop a", "start a"])
    assert.match(said, /was not replaced and was started again/)
  })

for (const [name, state] of [
  ["the other machine too", { both: true }],
  ["the bucket", { loses: true }],
])
  test(`a plan that would take ${name} is refused`, () => {
    const { status, said, calls } = up(["go"], state)
    assert.equal(status, 1)
    assert.deepEqual(calls, [])
    assert.match(said, /The plan changes more than it may/)
  })

test("run.sh refuses an apply that can take both machines, in words or in a plan", () => {
  const file = join(world, "state.json")
  const planOf = (...nodes) => {
    const changes = nodes.map((node) => ({
      address: `aws_instance.tape["${node}"]`,
    }))
    writeFileSync(
      join(world, "plan"),
      JSON.stringify({ resource_changes: changes })
    )
    return join(world, "plan")
  }
  const apply = (...args) => {
    writeFileSync(file, JSON.stringify({ calls: [], a: {}, b: {} }))
    return spawnSync(
      "bash",
      [join(here, "../../../run.sh"), "apply", ...args],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          STATE: file,
          AWS_ACCESS_KEY_ID: "made-up",
        },
      }
    )
  }
  for (const words of [
    ["-auto-approve"],
    ["-target=aws_instance.tape", "-auto-approve"],
    [planOf("a", "b")],
  ]) {
    const { status, stderr } = apply(...words)
    assert.equal(status, 1, words.join(" "))
    assert.match(stderr, /one after the other/i, words.join(" "))
  }
  for (const plan of [planOf("a"), planOf()])
    assert.equal(apply("-input=false", plan).status, 0)
})

test("run again after it was interrupted, it goes on with the second", () => {
  const { status, said, calls } = up(["go"], { a: { commit: NEW } })
  assert.equal(status, 0, said)
  assert.deepEqual(calls, ["stop b", B, REST])
})
