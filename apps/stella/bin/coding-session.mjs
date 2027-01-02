#!/usr/bin/env node
/** For a session of Stella's: starts other sessions on this server and reads them. The door is `src/door.ts`. */
import { parseArgs } from "node:util"

const HELP = `coding-session: other coding sessions on this server. Each has its own checkout, branch and pull request.

  coding-session start --title <title> [--repository owner/name] [--base branch] [--model provider/model] [--effort low|medium|high|xhigh|max] < task.md
      Starts one with the task from standard input. It knows nothing of you: write down all that it needs.
      Without the options it takes the repository, the model and the effort of yours, and the default branch.
      You get a message when it is done. End your turn until then.
  coding-session list
  coding-session read <id> [--after N]
  coding-session send <id> < message.md
  coding-session stop <id>
  coding-session ask < question.md
      Marks your own session as waiting for the owner, with the question. Only for what nobody but the owner can
      decide and without which you cannot go on. End your turn after it. The answer comes as a message.

Every answer is JSON.`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    title: { type: "string" },
    repository: { type: "string" },
    base: { type: "string" },
    model: { type: "string" },
    effort: { type: "string" },
    after: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
})
const [what, id] = positionals
const mine = process.env.CODING_SESSION ?? ""

async function call(path, body) {
  const answer = await fetch(
    `http://127.0.0.1:${process.env.CODING_LOCAL_PORT}/sessions${path}`,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-coding-session": mine,
          },
          body: JSON.stringify(body),
        }
  )
  const said = await answer.json()
  if (!answer.ok) throw new Error(said.error)
  return said
}

async function input() {
  let text = ""
  for await (const part of process.stdin.setEncoding("utf8")) text += part
  return text
}

async function run() {
  if (values.help || what === undefined) return HELP
  if (what === "list") return call("")
  if (what === "start") {
    if (!values.title) throw new Error("Give it a title: --title <title>.")
    const { session } = await call(`/${mine}`)
    return call("", {
      title: values.title,
      prompt: await input(),
      repository: values.repository ?? session.repository,
      base: values.base ?? null,
      model: values.model ?? session.model,
      effort: values.effort ?? session.effort,
    })
  }
  if (what === "ask") return call(`/${mine}/question`, { text: await input() })
  if (id === undefined) throw new Error(`Name the session.\n\n${HELP}`)
  if (what === "read") return call(`/${id}?after=${values.after ?? 0}`)
  if (what === "send") return call(`/${id}/messages`, { text: await input() })
  if (what === "stop") return call(`/${id}/stop`, {})
  throw new Error(`There is no "${what}".\n\n${HELP}`)
}

try {
  const said = await run()
  console.log(typeof said === "string" ? said : JSON.stringify(said, null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
