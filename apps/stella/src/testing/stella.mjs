#!/usr/bin/env node
/**
 * A stand-in for the `stella` program. Its words and events are those of stella 0.9.539. The
 * prompt says what it does, line by line: `say x`, `use x`, `fail x`, `wait`, `hang`, `steer x`,
 * `event {…}`. The conversation `ses-cut` was cut off in the middle of a turn.
 */
import { spawn } from "node:child_process"
import { appendFileSync } from "node:fs"

const args = process.argv.slice(2)
const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`)
let prompt = ""
for await (const part of process.stdin.setEncoding("utf8")) prompt += part
if (process.env.CODING_TEST_LOG)
  appendFileSync(
    process.env.CODING_TEST_LOG,
    `${JSON.stringify({ args, prompt, cwd: process.cwd() })}\n`
  )

const at = args.indexOf("--resume")
console.error(`stella: session ${at < 0 ? "ses-1-2" : args[at + 1]}`)
console.error("  models: discovering models")
if (args.includes("ses-cut") && args.at(-1) === "-") {
  const reason =
    "session `ses-cut` stopped partway through a turn, and a new prompt would skip the rest of it. Run `stella run --resume ses-cut` with no prompt to finish that turn, then give the next prompt"
  say({ schema_version: 1, status: "error", text: null, reason })
  process.exit(1)
}
// Before the first answer: a test stops the turn as soon as it has heard that one.
process.on("SIGTERM", () => {
  say({ schema_version: 1, status: "error", text: null, reason: "terminated" })
  process.exit(143)
})
if (process.env.CODING_TEST_FIRST !== "none")
  say({ type: "step_usage", cost_usd: 0.25 })
for (const line of prompt.split("\n")) {
  const [word, ...rest] = line.split(" ")
  const text = rest.join(" ")
  if (word === "say") say({ type: "text", text })
  if (word === "use")
    say({
      type: "tool_start",
      call: { call_id: "1", name: "bash", input: { command: text } },
    })
  if (word === "delegate") {
    say({
      type: "sub_agent",
      phase: { phase: "started", instruction_preview: text },
    })
    say({ type: "text", text: "from the subagent", sub_agent_id: "a" })
    say({ type: "step_usage", cost_usd: 0.5, sub_agent_id: "a" })
  }
  if (word === "steer")
    say({
      type: "steered",
      text: `[whistle — steering from another session] ${text}`,
      cause: "user",
    })
  if (word === "fail") {
    say({ schema_version: 1, status: "error", text: null, reason: text })
    process.exit(1)
  }
  if (word === "crash") {
    console.error(text)
    process.exit(101)
  }
  // An event as Stella's program writes it, word for word.
  if (word === "event") say(JSON.parse(text))
  // Takes no notice of a stop, and a program it started holds on to its output.
  if (word === "hang") {
    process.removeAllListeners("SIGTERM").on("SIGTERM", () => undefined)
    const held = spawn("sleep", ["60"], { stdio: ["ignore", 1, 2] })
    say({ type: "text", text: `hangs, with ${held.pid}` })
    await new Promise((resolve) => setTimeout(resolve, 6e4))
  }
  if (word === "wait") await new Promise((resolve) => setTimeout(resolve, 6e4))
}
say({ type: "run_complete", model: "m", cost_usd: 0.25 })
