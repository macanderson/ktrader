/**
 * The process of the gap scanner. It waits for its switch and watches while that is on. It only
 * reads from Kalshi: no import of it can place an order, and `gap-scan-reads-only.test.ts` holds it to that.
 */
import { openDocuments } from "@ktrader/db/blob"
import { scanSwitch } from "@ktrader/db/gap-scan"
import { createBudget } from "@ktrader/kalshi/budget"
import { LIVE_HOSTS } from "@ktrader/kalshi/hosts"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { authHeaders } from "@ktrader/kalshi/sign"
import { systemClock } from "@ktrader/live/clock"

import { ConfigError, readConfig } from "./config"
import { consoleLog, reasonOf } from "./log"
import { Scan } from "./scan"
import { followSwitch } from "./switch"

const log = consoleLog(Date.now)

function main(): void {
  const config = readConfig(process.env)
  const store = openDocuments(process.env)
  const { credentials } = config
  const rest = new KalshiRest({
    hosts: LIVE_HOSTS,
    sign: (method, path, now) => authHeaders(credentials, method, path, now),
    // A tenth of what Kalshi allows the account, so that the bots never wait for this.
    budget: createBudget({ capacity: 40, perSecond: 20 }),
  })
  const stop = followSwitch({
    isOn: async () => (await scanSwitch.load(store)).value?.isOn === true,
    start: async () =>
      Scan.start({
        config,
        rest,
        store,
        clock: systemClock,
        log,
        socketUrl: LIVE_HOSTS.socket,
      }),
    clock: systemClock,
    log,
  })
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      void stop().then(() => process.exit(0))
    })
}

try {
  main()
} catch (error) {
  log("error", reasonOf(error))
  // 78 is "configuration error" to systemd, which then does not start it again and again.
  process.exit(error instanceof ConfigError ? 78 : 1)
}
