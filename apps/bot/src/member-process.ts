/**
 * The bot of one user who is not the super user: one process for one tenant, on paper.
 *
 * It is `runBot` with a place of its own, apart from the process of the owner's bots, which
 * knows nothing of it. What is different here:
 *
 * - The tenant comes from `MEMBER_ACCOUNT` and `MEMBER_USER`, and has to be one whose account
 *   is not closed.
 * - It trades the first paper bot of that tenant and nothing else.
 * - It has no key to trade with, whatever the environment holds, and asks for none. Nothing
 *   falls back to the owner's key. Prices are read with the key of the system, at a small
 *   part of its allowance, so the owner's bots go no slower.
 * - It opens only what is shared with that user (`shared-only.ts`).
 *
 * REAL MONEY is off here until a tenant's own key can be opened by this process.
 * `docs/shared-strategies.md` says what is missing.
 */
import { OLD_BOTS } from "@ktrader/core/bots/list"
import { tenantDb } from "@ktrader/db/tenant-db"
import { listSharedStrategies } from "@ktrader/db/strategy-offers"
import { withAccount } from "@ktrader/db/tenancy"
import { memberOfBot } from "@ktrader/db/tenant-users"

import { ConfigError } from "./config"
import type { Env } from "./config"
import { jsonLog, reasonOf, sentence } from "./log"
import { createSharedOnly } from "./shared-only"
import { EXIT, runBot } from "./start"
import type { BotClients } from "./start"

/** What belongs to the process of the owner's bots: its disk, its exchange for practice and its keys for orders. */
const NOT_FOR_MEMBERS = [
  ...["BOT_JOURNAL_DIR", "BOT_PLACE", "BOT_ALLOW_DEMO"],
  ...["KALSHI_TRADE_API_KEY_ID", "KALSHI_TRADE_PRIVATE_KEY"],
  ...["KALSHI_DEMO_API_KEY_ID", "KALSHI_DEMO_PRIVATE_KEY"],
  "KALSHI_TRADE_SUBACCOUNT",
]

const withoutOwners = (env: Env): Env =>
  Object.fromEntries(
    Object.entries(env).filter(([name]) => !NOT_FOR_MEMBERS.includes(name))
  )

/**
 * Runs the paper bot of one member. Never rejects: the answer is the exit code.
 *
 * @param run Only a test hands in another one, to see what it is given.
 */
export async function runMemberBot(
  env: Env,
  clients: BotClients,
  run: typeof runBot = runBot
): Promise<number> {
  const { clock } = clients
  const accountId = env.MEMBER_ACCOUNT?.trim() ?? ""
  const userId = env.MEMBER_USER?.trim() ?? ""
  const log = jsonLog(
    () => clock.now(),
    () => userId || null,
    clients.write
  )
  try {
    if (accountId === "" || userId === "")
      throw new ConfigError(
        "Nobody said whose bot this is. Set MEMBER_ACCOUNT and MEMBER_USER to the ids of the tenant and of the user."
      )
    const db = env.DATABASE_URL ? await clients.getDb() : null
    if (!db)
      throw new ConfigError(
        "Without the database nobody can say what is shared with this user. Set DATABASE_URL."
      )
    const who = { accountId, userId }
    const viewer = await memberOfBot(who, db)
    if (!viewer)
      throw new ConfigError(
        "There is no user with an open account and the ids in MEMBER_ACCOUNT and MEMBER_USER."
      )
    const sharedOnly = createSharedOnly({
      clock,
      log,
      async read() {
        // An account that was closed meanwhile has nothing any more.
        if (!(await memberOfBot(who, db))) return []
        const shared = await withAccount(viewer, listSharedStrategies, db)
        return shared.map(({ ruleHash }) => ruleHash)
      },
    })
    await sharedOnly.start()
    const code = await run(
      withoutOwners(env),
      {
        ...clients,
        // Every row that this process reads or writes is that tenant's: Postgres refuses the others.
        getDb: () => Promise.resolve(tenantDb(db, viewer)),
        startSelfLearning: undefined,
      },
      undefined,
      { viewer, sharedOnly, runs: OLD_BOTS.filter(({ id }) => id === "paper") }
    )
    sharedOnly.stop()
    return code
  } catch (error) {
    const isSettings = error instanceof ConfigError
    log(
      "error",
      isSettings
        ? error.message
        : `The bot could not start: ${sentence(reasonOf(error))}`,
      { event: "bot_not_started" }
    )
    return isSettings ? EXIT.wrongSettings : EXIT.failed
  }
}
