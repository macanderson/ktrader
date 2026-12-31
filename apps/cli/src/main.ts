import { homedir } from "node:os"

import { run } from "./run"
import { send } from "./send"

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  home: homedir(),
  isTerminal: process.stdout.isTTY === true,
  send,
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
})
