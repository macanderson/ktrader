/**
 * The engine's process. It only reads from Kalshi: it holds a read-only key and has
 * no code path that places an order. Settings and secrets come from the environment:
 * see README.md.
 */
import { ConfigError, readConfig } from "./config"
import { consoleLog, reasonOf, sentence } from "./log"

const log = consoleLog(Date.now)

async function main(): Promise<number> {
  const { registry } = await readConfig(process.env)
  const names = registry.contractTypes.map(({ name }) => name).join("; ")
  log("info", `The settings are complete. The contract types are: ${names}.`)
  log("info", "This version of the engine has no work to do yet, so it ends.")
  return 0
}

main().then(
  (code) => {
    process.exit(code)
  },
  (error: unknown) => {
    if (error instanceof ConfigError) log("error", error.message)
    else
      log("error", `The engine could not start: ${sentence(reasonOf(error))}`)
    // 78 is "configuration error" to a service manager. Starting again would not help.
    process.exit(error instanceof ConfigError ? 78 : 1)
  }
)
