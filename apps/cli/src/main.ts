import { homedir } from "node:os"

import { text } from "node:stream/consumers"

import { run } from "./run"
import { send } from "./send"

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  home: homedir(),
  isTerminal: process.stdout.isTTY === true,
  send,
  read: () => text(process.stdin),
  out: (words) => process.stdout.write(`${words}\n`),
  err: (words) => process.stderr.write(`${words}\n`),
})
