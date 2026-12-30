/**
 * How the bot's server sends the owner its messages. The script is the real one. Docker,
 * systemd and AWS are stand-ins, and so are the folders of the server, so nothing leaves
 * this machine and nothing outside a temporary folder is touched.
 */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, it } from "node:test"

const ROOT = join(import.meta.dirname, "../..")
const read = (path) => readFileSync(join(ROOT, path), "utf8")

let folder
const at = (name) => join(folder, name)
const calls = () =>
  existsSync(at("calls"))
    ? readFileSync(at("calls"), "utf8").split("\n").filter(Boolean)
    : []
const sent = () => calls().filter((line) => line.startsWith("sent "))
const flag = (name) => writeFileSync(at(name), "")

const DOCKER = `#!/bin/bash
echo "docker $*" >>"$FOLDER/calls"
[[ $1 == run ]] || { [[ $1 != builder || ! -e $FOLDER/stuck ]]; exit; }
cat >"$FOLDER/input"
cat "$FOLDER/answer"
[[ ! -e $FOLDER/silent ]]`
const AWS = `#!/bin/bash
all=$*
case "$1 $2" in
"ssm get-parameter")
  [[ ! -e $FOLDER/away ]] || { echo "Could not connect" >&2; exit 255; }
  [[ $all == */ktrader/bot/ALARM_TOPIC* && ! -e $FOLDER/old-stack ]] || { echo "ParameterNotFound" >&2; exit 254; }
  echo the-topic ;;
"sns get-topic-attributes") if [[ -e $FOLDER/unconfirmed ]]; then echo 0; else echo 1; fi ;;
"sns publish")
  while (($#)); do
    case $1 in --topic-arn) topic=$2 ;; --subject) subject=$2 ;; --message) message=$2 ;; esac
    shift
  done
  if [[ -e $FOLDER/refuses && $subject == "$(cat "$FOLDER/refuses")"* ]]; then exit 255; fi
  echo "sent $topic|$subject|$message" >>"$FOLDER/calls" ;;
"cloudwatch put-metric-data")
  [[ ! -e $FOLDER/no-metric ]] || exit 255
  echo "metric" >>"$FOLDER/calls" ;;
esac`
const SYSTEMCTL = `#!/bin/bash
[[ $* != *NRestarts* ]] || echo 4`

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "bot-messages-"))
  mkdirSync(at("bin"))
  for (const [name, text] of Object.entries({
    docker: DOCKER,
    aws: AWS,
    systemctl: SYSTEMCTL,
  })) {
    writeFileSync(join(at("bin"), name), `${text}\n`)
    chmodSync(join(at("bin"), name), 0o755)
  }
  writeFileSync(at("aws.conf"), "REGION=us-east-2\n")
  // The one change to the script: the settings of the server are in the folder.
  const script = read("apps/bot/deploy/aws/ktrader-bot.sh")
  assert.ok(script.includes("/etc/ktrader/aws.conf"))
  writeFileSync(
    at("ktrader-bot.sh"),
    script.replaceAll("/etc/ktrader/aws.conf", at("aws.conf"))
  )
  answer([])
})
afterEach(() => rmSync(folder, { recursive: true }))

/** What the program in the container says at the next look. */
function answer(messages, memory = { seen: messages.length }) {
  writeFileSync(at("answer"), JSON.stringify({ memory, messages }))
}
const message = (id) => ({ id, subject: `About ${id}`, text: `All of ${id}.` })

function run(command = "heartbeat") {
  rmSync(at("calls"), { force: true })
  return spawnSync("bash", [at("ktrader-bot.sh"), command], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${at("bin")}:${process.env.PATH}`,
      FOLDER: folder,
      STATE_DIRECTORY: at("state"),
    },
  })
}
const input = () => JSON.parse(readFileSync(at("input"), "utf8"))
const waiting = () => readdirSync(at("state/waiting"))

describe("the messages of the bot's server", () => {
  it("sends each one once, and remembers what it told", () => {
    answer([message("one"), message("two")], { seen: "both" })
    const { status, stdout, stderr } = run()
    assert.equal(status, 0, stdout + stderr)
    assert.deepEqual(sent(), [
      "sent the-topic|About one|All of one.",
      "sent the-topic|About two|All of two.",
    ])
    assert.deepEqual(waiting(), [])
    answer([])
    run()
    assert.deepEqual(sent(), [])
    assert.deepEqual(JSON.parse(input().memory), { seen: "both" })
  })

  it("asks AWS for nothing but the sign of life while there is nothing to tell", () => {
    run()
    assert.deepEqual(
      calls().filter((line) => !line.startsWith("docker")),
      ["metric"]
    )
  })

  it("tells the program what only the server knows", () => {
    run()
    const { memory, server } = input()
    assert.equal(memory, "")
    assert.equal(server.restarts, 4)
    assert.equal(server.place, "a")
    assert.match(server.boot, /^[0-9a-f-]{36}$/)
  })

  it("still tells the owner when a bot is silent, and sends no sign of life", () => {
    flag("silent")
    answer([message("one")])
    assert.notEqual(run().status, 0)
    assert.equal(sent().length, 1)
    assert.ok(!calls().includes("metric"))
  })

  it("sends the sign of life when a message cannot be sent, and tries again later", () => {
    writeFileSync(at("refuses"), "About two")
    answer([message("one"), message("two")])
    assert.equal(run().status, 0)
    assert.ok(calls().includes("metric"))
    assert.equal(sent().length, 1)
    assert.deepEqual(waiting(), ["two.json"])
    rmSync(at("refuses"))
    answer([])
    run()
    assert.deepEqual(sent(), ["sent the-topic|About two|All of two."])
    assert.deepEqual(waiting(), [])
  })

  it("sends a message when the sign of life cannot be sent", () => {
    flag("no-metric")
    answer([message("one")])
    assert.notEqual(run().status, 0)
    assert.equal(sent().length, 1)
  })

  for (const [when, name] of [
    ["the stack is older than the messages", "old-stack"],
    ["nobody has confirmed the address", "unconfirmed"],
    ["AWS does not answer", "away"],
  ])
    it(`remembers nothing while ${when}, so that it is told later`, () => {
      flag(name)
      answer([message("one")])
      assert.equal(run().status, 0)
      assert.ok(calls().includes("metric"))
      assert.deepEqual(sent(), [])
      assert.ok(!existsSync(at("state/memory.json")))
      rmSync(at(name))
      run()
      assert.equal(sent().length, 1)
    })

  it("gets along with a version of the bot that knows no messages", () => {
    writeFileSync(at("answer"), "The bot's last sign of life is 9 seconds old.")
    assert.equal(run().status, 0)
    assert.ok(calls().includes("metric"))
    assert.deepEqual(sent(), [])
    assert.ok(!existsSync(at("state/memory.json")))
  })

  it("sends one to try it out, or says what is missing", () => {
    assert.equal(run("message").status, 0)
    assert.equal(sent().length, 1)
    flag("unconfirmed")
    const { status, stderr } = run("message")
    assert.notEqual(status, 0)
    assert.match(stderr, /open the link that AWS sends/)
  })
})

describe("the disk of the bot's server", () => {
  /** Runs one function of the script, with nothing of the rest. */
  const fill = () => {
    const [body] =
      /^fill\(\) \{\n[\s\S]*?^\}/m.exec(
        read("apps/bot/deploy/aws/ktrader-bot.sh")
      ) ?? []
    assert.ok(body)
    return spawnSync(
      "bash",
      [
        "-c",
        `set -euo pipefail\nsay() { echo "$*"; }\n${body}\nfill b\necho went on`,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${at("bin")}:${process.env.PATH}`,
          FOLDER: folder,
        },
      }
    )
  }

  it("loses the layers of old builds at every change of the version", () => {
    assert.match(fill().stdout, /went on/)
    assert.ok(calls().some((line) => /^docker builder prune -f /.test(line)))
    // Tidying up is no reason to give an update up.
    flag("stuck")
    assert.match(fill().stdout, /could not be removed[^]*went on/)
  })
})

describe("the folder that the bot and the recorder share", () => {
  it("is changed by one of the two at a time", () => {
    const lock = /exec 9>(\S+)/
    const [bot, recorder] = ["bot", "recorder"].map((app) =>
      read(`apps/${app}/deploy/aws/ktrader-${app}.sh`)
    )
    assert.equal(lock.exec(recorder)?.[1], lock.exec(bot)?.[1])
    for (const script of [bot, recorder])
      assert.match(script, /take_turn\n\s+git -C "\$CODE" checkout/)
  })
})
