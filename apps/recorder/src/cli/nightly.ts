/**
 * Runs the nightly check again by hand, for one day:
 * `pnpm --filter recorder nightly -- 2026-11-20`. It reads the manifests from
 * the primary store, asks Kalshi again and prints the line. What it fetches goes
 * to RECORDER_DATA_DIR/recheck, which is private like everything else. With
 * `--send` the line also goes to the status file and the webhook.
 */
import { join } from "node:path"

import { createBudget, wait } from "@ktrader/kalshi/budget"
import { LIVE_HOSTS } from "@ktrader/kalshi/hosts"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { authHeaders } from "@ktrader/kalshi/sign"

import { ConfigError, readConfig } from "../config"
import { dayStart } from "../format"
import { consoleLog, reasonOf } from "../log"
import { runNightly } from "../nightly"
import { sendLine } from "../notify"
import { readManifest } from "../reader"

async function main(env: NodeJS.ProcessEnv): Promise<void> {
  const args = process.argv.slice(2).filter((word) => word !== "--")
  const day = args.find((word) => !word.startsWith("--")) ?? ""
  if (Number.isNaN(dayStart(day)))
    throw new ConfigError(
      "Say which day to check, in UTC: pnpm --filter recorder nightly -- 2026-11-20"
    )
  const config = readConfig(env)
  const { credentials, primary, dataDir } = config
  const log = consoleLog(Date.now)
  const report = await runNightly({
    day,
    families: config.families,
    extraFamilies: config.extraFamilies,
    coins: Object.keys(config.indexIds),
    spot: ["kraken", "bitstamp"].flatMap((venue) =>
      config.coins.map((coin) => `${venue}:${coin}`)
    ),
    rest: new KalshiRest({
      hosts: LIVE_HOSTS,
      sign: (method, path, now) => authHeaders(credentials, method, path, now),
      // Slowly, because the recorder itself is asking Kalshi at the same time.
      budget: createBudget({ capacity: 100, perSecond: 10 }),
    }),
    manifest: (one) => readManifest(primary, one),
    dir: join(dataDir, "recheck"),
    // The recorder owns the stores. What this run fetched stays in the folder.
    save: () => Promise.resolve(),
    hasSecondCopy: config.second !== null,
    now: Date.now,
    log,
  })
  process.stdout.write(`${report.line}\n`)
  if (args.includes("--send"))
    await sendLine(report.line, {
      statusDir: join(dataDir, "status"),
      url: config.notifyUrl,
      topic: config.notifyTopic,
      secrets: config.secrets,
      fetch,
      sleep: (ms) => wait(ms),
      now: Date.now,
      log,
    })
}

main(process.env).catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof ConfigError ? error.message : `The check failed: ${reasonOf(error)}`}\n`
  )
  process.exitCode = 1
})
