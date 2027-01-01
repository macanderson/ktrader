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
  statSync,
  utimesSync,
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
/** Every question to AWS goes into a file of its own: `calls` has only what changes something. */
const AWS = `#!/bin/bash
all=$*
echo "$*" >>"$FOLDER/asked-aws"
case "$1 $2" in
"ssm get-parameter")
  [[ ! -e $FOLDER/away ]] || { echo "Could not connect" >&2; exit 255; }
  while [[ $1 != --name ]]; do shift; done
  case $2 in
  "$(cat "$FOLDER/stack")/ALARM_TOPIC") [[ -e $FOLDER/old-stack ]] || { echo the-topic; exit; } ;;
  /ktrader/bot/WEB_ADDRESS) [[ ! -e $FOLDER/address ]] || { cat "$FOLDER/address"; exit; } ;;
  /ktrader/bot/JOBS_SECRET) [[ ! -e $FOLDER/secret ]] || { cat "$FOLDER/secret"; exit; } ;;
  *) [[ ! -e $FOLDER/parameter-\${2##*/} ]] || { cat "$FOLDER/parameter-\${2##*/}"; exit; } ;;
  esac
  echo "ParameterNotFound" >&2; exit 254 ;;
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
/** Answers with the file that is named like the last part of the address, and as a dead address without it. */
const CURL = `#!/bin/bash
header=""
for one; do [[ $one != @- ]] || header=$(cat); done
echo "curl $*" >>"$FOLDER/calls"
echo "$header" >>"$FOLDER/headers"
case "\${*: -1}" in
*/api/jobs/health) name=jobs ;;
*/api/recorder/health) name=web-recorder ;;
http://127.0.0.1:8787/health) name=own-recorder ;;
esac
[[ -e $FOLDER/$name ]] || { printf '\\n000'; exit 7; }
cat "$FOLDER/$name"`
const SYSTEMCTL = `#!/bin/bash
[[ $* != *NRestarts* ]] || echo 4`

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "bot-messages-"))
  mkdirSync(at("bin"))
  for (const [name, text] of Object.entries({
    docker: DOCKER,
    aws: AWS,
    curl: CURL,
    systemctl: SYSTEMCTL,
  })) {
    writeFileSync(join(at("bin"), name), `${text}\n`)
    chmodSync(join(at("bin"), name), 0o755)
  }
  writeFileSync(at("aws.conf"), "REGION=us-east-2\n")
  // The one change to the script: the settings of the server are in the folder.
  const script = read("apps/bot/deploy/aws/ktrader-bot.sh")
  assert.ok(script.includes("/etc/ktrader/aws.conf"))
  assert.ok(script.includes("/etc/ktrader/mode.env"))
  writeFileSync(at("stack"), "/ktrader/bot")
  writeFileSync(
    at("ktrader-bot.sh"),
    script
      .replaceAll("/etc/ktrader/aws.conf", at("aws.conf"))
      .replaceAll("/etc/ktrader/mode.env", at("mode.env"))
  )
  answer([])
})
afterEach(() => rmSync(folder, { recursive: true }))

/** What the program in the container says at the next look. */
function answer(messages, memory = { seen: messages.length }, more = {}) {
  writeFileSync(at("answer"), JSON.stringify({ memory, messages, ...more }))
}
const message = (id) => ({ id, subject: `About ${id}`, text: `All of ${id}.` })

function run(command = "heartbeat") {
  rmSync(at("calls"), { force: true })
  rmSync(at("asked-aws"), { force: true })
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

  it("asks AWS for no topic while there is nothing to tell", () => {
    run()
    assert.deepEqual(
      calls().filter((line) => !line.startsWith("docker")),
      ["metric"]
    )
    const asked = readFileSync(at("asked-aws"), "utf8")
    assert.match(asked, /^cloudwatch put-metric-data /m)
    assert.doesNotMatch(asked, /ALARM_TOPIC|^sns /m)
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

describe("the health of the jobs and the recorder", () => {
  const SECRET = "only-the-jobs-know"
  const asked = () => calls().filter((line) => line.startsWith("curl "))
  const health = () => JSON.parse(readFileSync(at("state/health.json"), "utf8"))
  const says = (name, status, body) =>
    writeFileSync(at(name), `${body}\n${status}`)
  function setUp() {
    writeFileSync(at("address"), "https://web.example/")
    writeFileSync(at("secret"), SECRET)
    says(
      "jobs",
      503,
      '{"ok":false,"late":["news"],"problems":["Late."],"news":[{"id":"faded-1"}],"jobs":{}}'
    )
    says(
      "web-recorder",
      200,
      '{"recording":true,"server":{"ok":true,"index":{}}}'
    )
  }
  /** The last answers are from ten minutes ago. */
  const wait = () => {
    const then = new Date(Date.now() - 600_000)
    utimesSync(at("state/health.json"), then, then)
  }

  it("is asked for with the secret of the jobs, and the next look hears of it", () => {
    setUp()
    const { status, stdout, stderr } = run()
    assert.equal(status, 0, stdout + stderr)
    assert.equal(input().health, null)
    assert.deepEqual(
      asked().map((line) => line.split(" ").at(-1)),
      [
        "https://web.example/api/jobs/health",
        "https://web.example/api/recorder/health",
      ]
    )
    assert.equal(
      readFileSync(at("headers"), "utf8"),
      `Authorization: Bearer ${SECRET}\n`.repeat(2)
    )
    run()
    const { ts, jobs, recorder } = input().health
    assert.ok(Math.abs(ts - Date.now()) < 60_000)
    assert.equal(jobs.status, 503)
    assert.deepEqual(jobs.body.late, ["news"])
    // What the watch has to tell goes with it, for messages.mjs.
    assert.deepEqual(jobs.body.news, [{ id: "faded-1" }])
    assert.deepEqual(recorder, {
      status: 200,
      body: {
        ok: null,
        late: null,
        problems: null,
        news: null,
        recording: true,
        server: { ok: true },
      },
    })
  })

  it("keeps the secret out of the log, the list of processes and the disk", () => {
    setUp()
    const { stdout, stderr } = run()
    const seen = [stdout, stderr, ...calls()]
    for (const name of readdirSync(at("state"), { recursive: true }))
      if (!statSync(at(`state/${name}`)).isDirectory())
        seen.push(readFileSync(at(`state/${name}`), "utf8"))
    assert.ok(!seen.join("\n").includes(SECRET))
  })

  it("is asked for every five minutes and not at every look", () => {
    setUp()
    run()
    run()
    assert.deepEqual(asked(), [])
    wait()
    run()
    assert.equal(asked().length, 2)
  })

  for (const missing of ["address", "secret"])
    it(`is not asked for without the ${missing}, and that is no error`, () => {
      setUp()
      rmSync(at(missing))
      const { status, stderr } = run()
      assert.equal(status, 0)
      assert.equal(stderr, "")
      assert.deepEqual(asked(), [])
      const { jobs, recorder } = health()
      assert.deepEqual([jobs, recorder], [null, null])
    })

  it("never sends the secret over a line that anybody can read", () => {
    setUp()
    writeFileSync(at("address"), "http://web.example")
    const { status, stderr } = run()
    assert.equal(status, 0)
    assert.match(stderr, /has to begin with https/)
    assert.deepEqual(asked(), [])
    // messages.mjs tells the owner of it, as of any address that does not answer.
    const { jobs, recorder } = health()
    assert.deepEqual([jobs, recorder], [{ status: 0, body: null }, null])
  })

  it("does not take an address that is down for a recorder that is down", () => {
    setUp()
    rmSync(at("jobs"))
    rmSync(at("web-recorder"))
    assert.equal(run().status, 0)
    assert.ok(calls().includes("metric"))
    const { jobs, recorder } = health()
    assert.deepEqual(jobs, { status: 0, body: null })
    assert.equal(recorder, null)
  })

  it("gets along with an answer that is no JSON", () => {
    setUp()
    says("jobs", 502, "<html>\nBad gateway</html>")
    assert.equal(run().status, 0)
    assert.deepEqual(health().jobs, { status: 502, body: null })
  })

  it("stands next to how fast the bots are and how far the server's clock is off", () => {
    const index = { count: 3, middleMs: 400, slowMs: 2_100 }
    const speed = { real: { sinceTs: 1, day: { index } }, paper: null }
    answer([], undefined, { speed, clockGapMs: -2_000 })
    assert.equal(run().status, 0)
    assert.deepEqual(health().speed, speed)
    assert.equal(health().clockGapMs, -2_000)
  })

  it("gets along with a version of the bot that says neither", () => {
    assert.equal(run().status, 0)
    assert.equal(health().speed, null)
    assert.equal(health().clockGapMs, null)
    writeFileSync(at("answer"), "The bot's last sign of life is 9 seconds old.")
    wait()
    assert.equal(run().status, 0)
    assert.equal(health().speed, null)
  })

  it("asks a live recorder on the same server itself, without the web app", () => {
    says(
      "own-recorder",
      503,
      '{"ok":false,"recording":false,"problems":["Full."]}'
    )
    writeFileSync(
      at("mode.env"),
      "AWS_REGION=x\nRECORDER_DATA_DIR=/var/lib/ktrader-recorder/live\n"
    )
    assert.equal(run().status, 0)
    assert.deepEqual(health().recorder.body.problems, ["Full."])
    assert.equal(health().jobs, null)
    // A trial is no recording that anybody misses.
    writeFileSync(
      at("mode.env"),
      "RECORDER_DATA_DIR=/var/lib/ktrader-recorder/trial\n"
    )
    wait()
    run()
    assert.deepEqual(asked(), [])
  })

  it("still sends the sign of life and the messages when AWS names no setting", () => {
    flag("away")
    const { status, stderr } = run()
    assert.equal(status, 0)
    assert.ok(calls().includes("metric"))
    assert.match(stderr, /could not be asked for/)
  })
})

describe("two stacks in one account", () => {
  it("each have a topic of their own", () => {
    writeFileSync(at("aws.conf"), "BUCKET=recordings\nREGION=us-east-2\n")
    writeFileSync(at("stack"), "/ktrader/recorder")
    answer([message("one")])
    assert.equal(run().status, 0)
    assert.equal(sent().length, 1)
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

describe("the settings that the bot starts with", () => {
  const parameter = (name, value) =>
    writeFileSync(at(`parameter-${name}`), value)

  /** What systemd does before a start, with the folder for the file in place of /run/ktrader. */
  function secrets(missing = []) {
    const script = read("apps/bot/deploy/aws/ktrader-bot.sh")
    assert.ok(script.includes("file=/run/ktrader/bot-$1.env"))
    writeFileSync(
      at("ktrader-bot.sh"),
      script
        .replaceAll("/etc/ktrader/aws.conf", at("aws.conf"))
        .replaceAll("file=/run/ktrader/", `file=${folder}/run/`)
    )
    // Only root may give a file away.
    writeFileSync(join(at("bin"), "chown"), "#!/bin/bash\n")
    chmodSync(join(at("bin"), "chown"), 0o755)
    for (const name of [
      "KALSHI_API_KEY_ID",
      "KALSHI_PRIVATE_KEY",
      "BLOB_READ_WRITE_TOKEN",
      "DATABASE_URL",
    ])
      if (!missing.includes(name)) parameter(name, "made-up")
    const result = spawnSync("bash", [at("ktrader-bot.sh"), "secrets", "a"], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${at("bin")}:${process.env.PATH}`,
        FOLDER: folder,
      },
    })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    return readFileSync(at("run/bot-a.env"), "utf8").split("\n")
  }

  it("name the subaccount that real money trades in", () => {
    parameter("KALSHI_TRADE_SUBACCOUNT", "3")
    assert.ok(secrets().includes("KALSHI_TRADE_SUBACCOUNT=3"))
  })

  it("leave the subaccount empty when there is none", () => {
    assert.ok(secrets().includes("KALSHI_TRADE_SUBACCOUNT="))
  })

  it("name the Blob store and no bucket while there is no DOCUMENTS_BUCKET", () => {
    assert.deepEqual(secrets(), [
      "KALSHI_API_KEY_ID=made-up",
      "KALSHI_PRIVATE_KEY=made-up",
      "KALSHI_TRADE_API_KEY_ID=",
      "KALSHI_TRADE_PRIVATE_KEY=",
      "KALSHI_TRADE_SUBACCOUNT=",
      "BLOB_READ_WRITE_TOKEN=made-up",
      "DATABASE_URL='made-up'",
      "",
    ])
  })

  it("name the authority of our own Postgres in one line once there is one", () => {
    const pem =
      "-----BEGIN CERTIFICATE-----\nmade-up\n-----END CERTIFICATE-----"
    parameter("DATABASE_CA", pem)
    const line = secrets().find((some) => some.startsWith("DATABASE_CA="))
    const text = Buffer.from(line.slice("DATABASE_CA=".length), "base64")
    assert.equal(text.toString("utf8").trim(), pem)
  })

  it("name the bucket with its region and not the Blob store once there is one", () => {
    parameter("DOCUMENTS_BUCKET", "my-bucket")
    const lines = secrets()
    assert.ok(lines.includes("DOCUMENTS_BUCKET=my-bucket"))
    assert.ok(lines.includes("AWS_REGION=us-east-2"))
    // An older version must refuse to start and never trade by the books in the Blob store.
    assert.ok(!lines.some((line) => line.startsWith("BLOB_READ_WRITE_TOKEN")))
  })

  it("need no token of the Blob store once there is a bucket", () => {
    parameter("DOCUMENTS_BUCKET", "my-bucket")
    assert.ok(
      secrets(["BLOB_READ_WRITE_TOKEN"]).includes("DOCUMENTS_BUCKET=my-bucket")
    )
  })
})

describe("the folder that the bot and the recorder share", () => {
  it("is changed by one of the two at a time", () => {
    const lock = /exec 9>(\S+)/
    const [bot, recorder] = ["bot", "recorder"].map((app) =>
      read(`apps/${app}/deploy/aws/ktrader-${app}.sh`)
    )
    assert.equal(lock.exec(recorder)?.[1], lock.exec(bot)?.[1])
    for (const script of [bot, recorder]) {
      const [update = ""] = /^update\)\n[^]*?^ {2};;$/m.exec(script) ?? []
      const [turn, checkout] = [
        "\n  take_turn\n",
        '\n  git -C "$CODE" checkout',
      ].map((step) => update.indexOf(step))
      // The lock comes first, whatever is asked between the two.
      assert.ok(turn > 0 && checkout > turn)
    }
  })
})

describe("a move to another version", () => {
  it("reads the words with which the bot on paper says that it is ready", () => {
    const [, filter = ""] =
      /^ready_sides\(\) \{\n([^]*?)^\}$/m.exec(
        read("apps/bot/deploy/aws/ktrader-bot.sh")
      ) ?? []
    const trader = read("apps/bot/src/trader.ts")
    const words = [...filter.matchAll(/startswith\("(.+?)"\)/g)]
      .map(([, text]) => text)
      .filter((text) => text !== "Real money: ")
    assert.equal(words.length, 2)
    // Versions that are built already say exactly these, and a move back reads them too.
    for (const text of words)
      assert.match(trader, new RegExp(`["\`]${text.replace(".", "\\.")}`))
  })
})
