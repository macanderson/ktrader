/** The stream's process. Settings and secrets come from the environment: see README.md. */
import { ConfigError, readConfig } from "./config"
import { consoleLog, reasonOf, sentence } from "./log"

const log = consoleLog(Date.now)

try {
  readConfig(process.env)
  log("info", "The settings are complete.")
  log("info", "This version of the stream has no work to do yet, so it ends.")
} catch (error) {
  if (error instanceof ConfigError) log("error", error.message)
  else log("error", `The stream could not start: ${sentence(reasonOf(error))}`)
  // 78 is "configuration error" to a service manager. Starting again would not help.
  process.exitCode = error instanceof ConfigError ? 78 : 1
}
