/**
 * A person's own Kalshi key with two tenants and a real database: what is kept, who can see and
 * open it, and that no private key comes back or reaches a log. Every key is made for the run.
 */
import { generateKeyPairSync, type KeyObject } from "node:crypto"

import type { Db, Viewer } from "@ktrader/db"
import { readEncryptedKey } from "@ktrader/db/connections"
import { saveBot } from "@ktrader/db/customer-bots"
import { withAccount, withOperator } from "@ktrader/db/tenancy"
import { createTenant } from "@ktrader/db/tenant-users"
import { bot, fillCatalog } from "@ktrader/db/testing/accounts"
import {
  deployAndSignIn,
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import type * as Store from "@ktrader/vault/store"
import { type SQL, sql } from "drizzle-orm"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import type { KeyGiven } from "../lib/kalshi-key"

import {
  type KalshiKeyTools,
  readKalshiKey,
  removeKalshiKey,
  saveKalshiKey,
  testKalshiKey,
} from "./kalshi-key"

// Watched, and otherwise as it is.
const lockKey = vi.hoisted(() => vi.fn<typeof Store.lockKey>())
vi.mock("@ktrader/vault/store", async (original) => {
  const real = await original<typeof Store>()
  lockKey.mockImplementation(real.lockKey)
  return { ...real, lockKey }
})

const NOW = Date.UTC(2027, 0, 2, 12)
const owner: Viewer = { userId: "owner", role: "owner" }
const member = (name: string): Viewer => ({
  ...{ accountId: `tenant-${name}`, userId: `user-${name}`, role: "member" },
})
const anna = member("anna")
const bert = member("bert")

const pem = (key: KeyObject): string =>
  key.export({ format: "pem", type: "pkcs8" }).toString()
const publicPem = (key: KeyObject): string =>
  key.export({ format: "pem", type: "spki" }).toString()
const ed = generateKeyPairSync("ed25519")
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
const lock = generateKeyPairSync("x25519")
const LOCKED = {
  VAULT_PUBLIC_KEY: Buffer.from(publicPem(lock.publicKey)).toString("base64"),
}
const ID = "1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d"
const OTHER_ID = "9f8e7d6c-5b4a-4938-8271-605f4e3d2c1b"
const given: KeyGiven = {
  ...{ keyId: ID, privateKey: pem(ed.privateKey), publicKey: "" },
}

/** Kalshi as it answers for a key that it knows. */
const kalshi = (scopes = ["read", "write"]) =>
  vi.fn<typeof fetch>((_, init) =>
    Promise.resolve(
      Response.json({
        api_keys: [
          {
            api_key_id: (init?.headers as Record<string, string>)[
              "KALSHI-ACCESS-KEY"
            ],
            ...{ name: "ktrader", scopes },
          },
        ],
      })
    )
  )
const refusing = () =>
  Promise.resolve(
    Response.json(
      { error: { code: "authentication_error", details: "NOT_FOUND" } },
      { status: 401 }
    )
  )

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await deployAndSignIn(test, "ktrader_runtime, made after accounts")
  await fillCatalog(db)
  for (const { accountId = "", userId } of [anna, bert])
    await withOperator(
      { operatorId: "tester" },
      "test",
      (scope) =>
        createTenant(
          scope,
          {
            ...{ accountId, userId, email: `${userId}@example.com` },
            ...{ firstName: "A", lastName: "B" },
          },
          NOW
        ),
      db
    )
})
afterAll(() => test.close())

let count = 0
const toolsOf = (
  viewer: Viewer,
  ask: typeof fetch = kalshi(),
  env: KalshiKeyTools["env"] = LOCKED
): KalshiKeyTools => ({
  ...{ viewer, ask, env },
  openDb: () => Promise.resolve(db),
  now: () => NOW,
  newId: () => `connection-${++count}`,
})
/** What stands in the database, past every wall between tenants. */
const everything = (query: SQL) =>
  withOperator(
    { operatorId: "tester" },
    "test",
    async (scope) =>
      ((await scope.db.execute(query)) as { rows: unknown[] }).rows,
    db
  )
const sealedOf = (accountId: string) =>
  withOperator(
    { operatorId: "tester" },
    "test",
    (scope) => readEncryptedKey(scope, accountId, `connection-${count}`),
    db
  )

/** Everything that was written to a log, and every line of a private key that must not be in it. */
const logged: string[] = []
const SECRETS = [ed, rsa].flatMap(({ privateKey }) =>
  pem(privateKey).split("\n").slice(1, -2)
)
const holdsNoKey = (value: unknown): void => {
  const text = typeof value === "string" ? value : JSON.stringify(value)
  for (const secret of SECRETS) expect(text).not.toContain(secret)
}
beforeEach(async () => {
  logged.length = 0
  for (const name of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, name).mockImplementation((...lines) => {
      logged.push(lines.map(String).join(" "))
    })
  for (const viewer of [owner, anna, bert])
    await removeKalshiKey(toolsOf(viewer))
  return () => {
    holdsNoKey(logged)
    vi.restoreAllMocks()
  }
})

describe("a key that works", () => {
  it.each([
    ["Ed25519", ed, "ed25519"],
    ["RSA", rsa, "rsa"],
  ] as const)(
    "is saved with what Kalshi says of it: %s",
    async (_, pair, type) => {
      const answer = await saveKalshiKey(toolsOf(anna), {
        keyId: ID,
        privateKey: pem(pair.privateKey).replaceAll("\n", "\r\n"),
        publicKey: publicPem(pair.publicKey),
      })
      const shown = {
        ...{ type, hint: "1a2b…5c6d", trades: true, subaccount: null },
        ...{ addedTs: NOW, workedTs: NOW, isRefused: false },
      }
      expect(answer).toMatchObject({ ok: true, value: { now: { key: shown } } })
      const read = await readKalshiKey(toolsOf(anna))
      expect(read.key).toEqual(shown)
      holdsNoKey([answer, read])
      expect(JSON.stringify([answer, read])).not.toContain(ID)
    }
  )

  it("is told from one that can only read", async () => {
    expect(
      await testKalshiKey(toolsOf(anna, kalshi(["read"])), given)
    ).toMatchObject({ ok: true, value: { checked: { trades: false } } })
  })

  it("is not kept by a check alone", async () => {
    const answer = await testKalshiKey(toolsOf(anna), given)
    expect(answer).toMatchObject({ ok: true, value: { now: { key: null } } })
    expect((await readKalshiKey(toolsOf(anna))).key).toBeNull()
  })

  it("takes the place of the one before, and can be removed", async () => {
    await saveKalshiKey(toolsOf(anna), given)
    await saveKalshiKey(toolsOf(anna), {
      ...{ keyId: OTHER_ID, privateKey: pem(rsa.privateKey), publicKey: "" },
    })
    expect((await readKalshiKey(toolsOf(anna))).key).toMatchObject({
      ...{ type: "rsa", hint: "9f8e…2c1b" },
    })
    const rows = async () =>
      (
        await everything(
          sql`select id from ktrader.trading_connections where account_id = ${anna.accountId} and encrypted_key is not null`
        )
      ).length
    expect(await rows()).toBe(1)
    expect(await removeKalshiKey(toolsOf(anna))).toMatchObject({
      ...{ ok: true, value: { now: { key: null } } },
    })
    expect(await rows()).toBe(0)
  })
})

describe("a key that is not saved", () => {
  const untouched = async (
    answer: ReturnType<typeof saveKalshiKey>,
    expected: { status: number; reason: string; words: string }
  ) => {
    const { status, reason, words } = expected
    const got = await answer
    expect(got).toMatchObject({ ok: false, status, refusal: { reason } })
    expect(JSON.stringify(got)).toContain(words)
    holdsNoKey(got)
    // The one from before is still there.
    expect((await readKalshiKey(toolsOf(anna))).key?.hint).toBe("9f8e…2c1b")
  }
  beforeEach(async () => {
    await saveKalshiKey(toolsOf(anna), { ...given, keyId: OTHER_ID })
  })

  it("because Kalshi refuses it", () =>
    untouched(saveKalshiKey(toolsOf(anna, refusing), given), {
      ...{ status: 400, reason: "refused", words: "does not know" },
    }))

  it("because Kalshi cannot be reached, and it is not called wrong", () =>
    untouched(
      saveKalshiKey(
        toolsOf(anna, () => Promise.reject(new TypeError("fetch failed"))),
        given
      ),
      {
        ...{ status: 503, reason: "not_checked" },
        words: "Nothing is wrong with your key.",
      }
    ))

  it.each<[string, Partial<KeyGiven>, string, string]>([
    [
      "the public key is of another pair",
      { publicKey: publicPem(rsa.publicKey) },
      ...(["bad_public_key", "does not belong to this private key"] as const),
    ],
    [
      "the public key stands in the private field",
      { privateKey: publicPem(ed.publicKey) },
      ...(["bad_private_key", "This is the public key."] as const),
    ],
    [
      "the private key stands in the public field",
      { publicKey: pem(ed.privateKey) },
      ...(["bad_public_key", "This is a private key."] as const),
    ],
    [
      "the private key is damaged",
      { privateKey: pem(rsa.privateKey).slice(0, 700) },
      ...(["bad_private_key", "damaged"] as const),
    ],
    [
      "the ID is a file",
      { keyId: pem(ed.privateKey) },
      ...(["bad_key_id", "a key file and not the ID"] as const),
    ],
  ])("because %s, and Kalshi is not asked", async (_, part, reason, words) => {
    const ask = kalshi()
    await untouched(saveKalshiKey(toolsOf(anna, ask), { ...given, ...part }), {
      ...{ status: 400, reason, words },
    })
    expect(ask).not.toHaveBeenCalled()
  })

  it("because this server has no lock, and then it says so beforehand", async () => {
    const without = toolsOf(anna, kalshi(), {})
    await untouched(saveKalshiKey(without, given), {
      ...{ status: 503, reason: "no_lock", words: "not saved" },
    })
    expect(await readKalshiKey(without)).toMatchObject({
      ...{ lacks: "lock", lockSetting: null },
    })
    expect(await readKalshiKey({ ...without, viewer: owner })).toMatchObject({
      ...{ lacks: "lock", lockSetting: "VAULT_PUBLIC_KEY" },
    })
  })
})

describe("two tenants", () => {
  it("each see, replace and remove their own key alone", async () => {
    await saveKalshiKey(toolsOf(anna), given)
    for (const other of [bert, owner])
      expect((await readKalshiKey(toolsOf(other))).key).toBeNull()
    await saveKalshiKey(toolsOf(bert), { ...given, keyId: OTHER_ID })
    await removeKalshiKey(toolsOf(bert))
    await removeKalshiKey(toolsOf(owner))
    expect((await readKalshiKey(toolsOf(anna))).key?.hint).toBe("1a2b…5c6d")
  })

  // That it opens nowhere else is in `packages/vault/src/rows.test.ts`: nothing here may open one.
  it("have keys that are locked for their own row", async () => {
    for (const viewer of [anna, bert]) {
      lockKey.mockClear()
      await saveKalshiKey(toolsOf(viewer), given)
      expect(lockKey.mock.calls.map(([, place]) => place)).toEqual([
        {
          accountId: viewer.accountId,
          ...{ id: `connection-${count}`, exchange: "kalshi" },
        },
      ])
      expect(await sealedOf(viewer.accountId ?? "")).toBe(
        lockKey.mock.results[0]?.value
      )
    }
  })

  it("keep nothing in the whole database that holds a key or its ID", async () => {
    await saveKalshiKey(toolsOf(anna), given)
    const sealed = (await sealedOf("tenant-anna")) ?? ""
    for (const table of ["trading_connections", "audit_log"]) {
      const rows = await everything(
        sql`select t::text as line from ktrader.${sql.identifier(table)} t`
      )
      expect(rows.length).toBeGreaterThan(0)
      holdsNoKey(rows)
      expect(JSON.stringify(rows)).not.toContain(ID)
    }
    holdsNoKey(
      sealed.split(".").map((part) => Buffer.from(part, "base64url").toString())
    )
  })

  it("never fall back to the key of the server", async () => {
    const env = { ...LOCKED, KALSHI_API_KEY_ID: "made-up-id-of-the-server" }
    const read = (viewer: Viewer) =>
      readKalshiKey(toolsOf(viewer, kalshi(), env))
    expect(await read(anna)).toMatchObject({ key: null, usesServerKey: false })
    // The owner's bots and prices do, whatever is saved here.
    expect(await read(owner)).toMatchObject({ key: null, usesServerKey: true })
    await saveKalshiKey(toolsOf(owner, kalshi(), env), given)
    expect(await read(owner)).toMatchObject({ usesServerKey: true })
  })
})

it("is not taken from a bot that trades with it", async () => {
  await saveKalshiKey(toolsOf(anna), given)
  const { accountId = "", userId } = anna
  const inAccount = (state: "active" | "archived") =>
    withAccount(
      { accountId, userId, role: "member" },
      (scope) =>
        saveBot(
          scope,
          bot({ mode: "live", state, connectionId: `connection-${held}` })
        ),
      db
    )
  const held = count
  await inAccount("active")
  for (const answer of [
    await saveKalshiKey(toolsOf(anna), { ...given, keyId: OTHER_ID }),
    await removeKalshiKey(toolsOf(anna)),
  ])
    expect(answer).toMatchObject({ ok: false, status: 409 })
  expect((await readKalshiKey(toolsOf(anna))).key?.hint).toBe("1a2b…5c6d")
  await inAccount("archived")
  expect(await removeKalshiKey(toolsOf(anna))).toMatchObject({ ok: true })
})
