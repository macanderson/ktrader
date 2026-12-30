import { run } from "./run"
import { send } from "./send"

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  send,
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
})
