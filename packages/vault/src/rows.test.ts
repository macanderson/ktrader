/** Locked keys of two tenants in a real database, and one that somebody copies from row to row. */
import { generateKeyPairSync } from "node:crypto"

import { ensureSchema } from "@ktrader/db/client"
import {
  listConnections,
  readEncryptedKey,
  setOnlyConnection,
} from "@ktrader/db/connections"
import { withAccount, withOperator } from "@ktrader/db/tenancy"
import { createTenant } from "@ktrader/db/tenant-users"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { afterAll, beforeAll, expect, it } from "vitest"

import { openKey } from "./open"
import { lockKey } from "./store"

const NOW = Date.UTC(2027, 0, 2, 12)
// Made for this run alone. It opens nothing else.
const lock = generateKeyPairSync("x25519")
const PLACE = { id: "one", exchange: "kalshi" } as const
const NAMES = ["anna", "bert"] as const

let test: TestDatabase
const keyIdOf = (name: string): string => `made-up-id-of-${name}`
const asOperator = <T>(work: Parameters<typeof withOperator<T>>[2]) =>
  withOperator({ operatorId: "tester" }, "test", work, test.db)

/** What the bot of this tenant gets when it opens the key in its own row. */
const opened = async (accountId: string) => {
  const sealed = await asOperator((scope) =>
    readEncryptedKey(scope, accountId, PLACE.id)
  )
  return openKey(lock.privateKey, { accountId, ...PLACE }, sealed ?? "")
}

beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
  for (const name of NAMES) {
    await asOperator((scope) =>
      createTenant(
        scope,
        {
          ...{ accountId: name, userId: name, email: `${name}@example.com` },
          ...{ firstName: "A", lastName: "B" },
        },
        NOW
      )
    )
    const { privateKey } = generateKeyPairSync("ed25519")
    await withAccount(
      { accountId: name, userId: name, role: "member" },
      (scope) =>
        setOnlyConnection(scope, "kalshi", {
          ...{ ...PLACE, keyName: "Kalshi", scopes: ["read"] },
          ...{ subaccount: null, keyType: "ed25519", keyHint: null },
          ...{ addedTs: NOW, checkedTs: NOW },
          encryptedKey: lockKey(
            lock.publicKey,
            { accountId: name, ...PLACE },
            { keyId: keyIdOf(name), privateKey }
          ),
        }),
      test.db
    )
  }
})
afterAll(() => test.close())

it("opens for the tenant it belongs to, and for nobody once it lies in another's row", async () => {
  for (const name of NAMES)
    expect((await opened(name))?.keyId).toBe(keyIdOf(name))
  // Both connections have the same id, so the row is the only thing that differs.
  await test.postgres.exec(`
    update ktrader.trading_connections set encrypted_key =
      (select encrypted_key from ktrader.trading_connections where account_id = 'anna')
    where account_id = 'bert'`)
  expect(await opened("bert")).toBeNull()
  expect((await opened("anna"))?.keyId).toBe(keyIdOf("anna"))
})

it("is not shown to its own tenant, and another tenant does not see that it is there", async () => {
  const seen = await withAccount(
    { accountId: "bert", userId: "bert", role: "member" },
    listConnections,
    test.db
  )
  expect(seen.map(({ accountId }) => accountId)).toEqual(["bert"])
  expect(seen[0]).not.toHaveProperty("encryptedKey")
})
