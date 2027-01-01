#!/usr/bin/env node
// Stands in for `aws` with its Session Manager plugin in ask.test.mjs: no AWS at all. It does what
// the real ones do with the session's document (session.json.tpl), as far as `lake` can tell:
//
// - a role starts only the documents that it may: MADE_UP_MAY, such as "author" or "author judge"
// - the request has to match the document's `allowedPattern`, and is then put into its command as text
// - the command runs through `sh -c`, with `runuser` and the program's folder replaced by made-up ones
// - the answer comes between lines of the plugin's own, with the line ends of a terminal
// - a session whose input has ended is over before it began, as the real plugin has it
//
// MADE_UP_CUT=1 loses the second half of the answer. MADE_UP_CALLS names a file that gets a line a call.
// MADE_UP_BROKEN=<login> lets the session of that login fail, and not for want of a right.
import { spawnSync } from "node:child_process"
import { appendFileSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const [service, action, ...rest] = process.argv.slice(2)
const option = (name) => rest[rest.indexOf(name) + 1]
if (process.env.MADE_UP_CALLS)
  appendFileSync(
    process.env.MADE_UP_CALLS,
    `${[service, action, ...(action === "start-session" ? [option("--document-name")] : [])].join(" ")}\n`
  )

if (service === "ec2" && action === "describe-instances") {
  console.log("i-0123456789abcdef0")
  process.exit(0)
}
if (service !== "ssm" || action !== "start-session") {
  console.error(`The stand-in for aws does not know: ${service} ${action}`)
  process.exit(252)
}

const name = option("--document-name")
const login = name.replace(/^ktrader-lake-ask-/, "")
if (!(process.env.MADE_UP_MAY ?? "").split(" ").includes(login)) {
  console.error(
    `\nAn error occurred (AccessDeniedException) when calling the StartSession operation: User: arn:aws:sts::123456789012:assumed-role/made-up/made-up is not authorized to perform: ssm:StartSession on resource: arn:aws:ssm:us-east-2:123456789012:document/${name} because no identity-based policy allows the ssm:StartSession action`
  )
  process.exit(254)
}
if (process.env.MADE_UP_BROKEN === login) {
  console.error(
    "\nAn error occurred (TargetNotConnected) when calling the StartSession operation: i-0123456789abcdef0 is not connected."
  )
  process.exit(254)
}
const document = JSON.parse(
  readFileSync(join(here, "session.json.tpl"), "utf8").replaceAll(
    "${login}",
    login
  )
)
const [request] = JSON.parse(option("--parameters")).request
if (!new RegExp(document.parameters.request.allowedPattern).test(request)) {
  console.error(
    "\nAn error occurred (ValidationException) when calling the StartSession operation: Parameter request does not match the allowed pattern"
  )
  process.exit(254)
}

const id = "made-up-0123456789abcdef0"
process.stdout.write(`\nStarting session with SessionId: ${id}\n`)
const ended = await Promise.race([
  new Promise((done) => process.stdin.once("end", () => done(true)).resume()),
  sleep(50).then(() => false),
])
if (ended) {
  process.stdout.write("\n\nCannot perform start session: EOF\n")
  process.exit(255)
}
const command = document.properties.linux.commands
  .replace("{{ request }}", request)
  .replace("/usr/local/libexec/ktrader-lake-ask/", `${here}/`)
const { stdout } = spawnSync("sh", ["-c", command], {
  stdio: ["ignore", "pipe", "inherit"],
  maxBuffer: 1 << 30,
})
const answer = stdout.toString("latin1").replaceAll("\n", "\r\n")
process.stdout.write(
  process.env.MADE_UP_CUT ? answer.slice(0, answer.length / 2) : answer
)
process.stdout.write(`\n\nExiting session with sessionId: ${id}.\n\n`)
process.exit(0)
