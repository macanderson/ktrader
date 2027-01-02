import {
  getDb,
  getViewer,
  tenantOf,
  type Viewer,
  withOperator,
} from "@ktrader/db"
import { listUserProfiles } from "@ktrader/db/tenant-users"
import { openAccount } from "@ktrader/live/jobs/books-account"
import { bulkRest } from "@ktrader/live/jobs/kalshi"

import { logError } from "../../../../server/log"
import { readKeyOf } from "../../../../server/read-key"
import { runStatements } from "../../../../server/statement-job"
import { cronJob } from "../cron"

/** The first run reads an account from its first day on. Each one after it the last two days. */
export const maxDuration = 300

/** For the results of markets. It holds no key. */
const rest = bulkRest()

/** The owner, and one user of every other tenant. When the others cannot be listed, the owner's account is still read. */
async function tenants(): Promise<{
  viewers: Viewer[]
  problem: string | null
}> {
  const owner = await getViewer()
  try {
    const users = await withOperator(
      { operatorId: "statements-job" },
      "The scheduled reading of each tenant's own account for its statements",
      listUserProfiles
    )
    const members = new Map(
      users.map(({ accountId, userId }) => [
        accountId,
        { accountId, userId, role: "member" as const },
      ])
    )
    members.delete(tenantOf(owner))
    return { viewers: [owner, ...members.values()], problem: null }
  } catch (error) {
    logError("listing the tenants for their statements", error)
    return {
      viewers: [owner],
      problem: "The other tenants could not be listed.",
    }
  }
}

/** Every hour: keeps what is new in each tenant's account at Kalshi, read with that tenant's own key. */
export const GET = cronJob("statements", maxDuration, (tools) =>
  runStatements({
    ...tools,
    ...{ openDb: getDb, tenants, rest },
    accountOf: async (viewer) => {
      const key = await readKeyOf(viewer)
      return key.credentials ? openAccount(key, process.env) : null
    },
  })
)
