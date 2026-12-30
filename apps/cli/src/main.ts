import { run } from "./run"

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  fetch,
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
})
