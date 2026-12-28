/** `pnpm --filter recorder read -- lines KXBTC15M 2026-11-20T15`. See README.md. */
import { consoleLog, reasonOf } from "../log"
import { SealedError } from "../reader"
import { openStore, StoreSettingError } from "../open-store"

import { readCommand, UsageError } from "./read-command"

const say = (text: string): void => {
  process.stderr.write(`${text}\n`)
}

async function main(env: NodeJS.ProcessEnv): Promise<void> {
  const primary = openStore(env.RECORDER_PRIMARY, "RECORDER_PRIMARY", env)
  if (!primary) throw new UsageError('RECORDER_PRIMARY may not be "none".')
  await readCommand({
    // pnpm passes its own "--" along.
    args: process.argv
      .slice(2)
      .filter((word, i) => !(i === 0 && word === "--")),
    primary,
    second: openStore(
      env.RECORDER_SECOND_COPY ?? "none",
      "RECORDER_SECOND_COPY",
      env
    ),
    now: Date.now(),
    out: (text) => process.stdout.write(text),
    log: consoleLog(Date.now),
  })
}

main(process.env).catch((error: unknown) => {
  const known =
    error instanceof UsageError ||
    error instanceof SealedError ||
    error instanceof StoreSettingError
  say(known ? error.message : `Reading failed: ${reasonOf(error)}`)
  process.exitCode = known ? 2 : 1
})
