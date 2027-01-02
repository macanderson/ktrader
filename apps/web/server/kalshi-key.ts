/**
 * A person's own Kalshi key: checked with Kalshi, locked, and kept in the row of their tenant
 * (`trading_connections`). `docs/tenants.md`, "A person's own Kalshi key", says who can do what.
 *
 * Nothing uses a saved key yet. The owner's bots, prices and reports go on with the key of the
 * environment (`environmentVault`), whatever is saved here, and nobody else has any of them.
 *
 * This server can lock a key and cannot open one, so a key is checked while the person hands it
 * over. No sentence, log line or answer from here holds a part of it.
 */
import { canTrade, checkKey } from "@ktrader/kalshi/key-check"
import {
  isPair,
  readKeyId,
  readPrivateKey,
  readPublicKey,
  shortKeyId,
  typeOfKey,
} from "@ktrader/kalshi/key-file"
import { CredentialError } from "@ktrader/kalshi/sign"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"
import { lockKey, LOCK_SETTING, readLock } from "@ktrader/vault/store"
import type { Db, Viewer } from "@ktrader/db"
import {
  KeyInUseError,
  listConnections,
  setOnlyConnection,
} from "@ktrader/db/connections"
import type { NewConnection } from "@ktrader/db/connections"
import { type AccountScope, withAccount } from "@ktrader/db/tenancy"
import { isSuperUser, tenantOf } from "@ktrader/db/tenant"

import type {
  KalshiKeyAnswer,
  KalshiKeyReading,
  KeyFacts,
  KeyGiven,
} from "../lib/kalshi-key"

import { no, yes } from "./capabilities/handler"
import type { Answer } from "./http"

export interface KalshiKeyTools {
  viewer: Viewer
  /** Null when no database is connected. */
  openDb(): Promise<Db | null>
  env: Readonly<Record<string, string | undefined>>
  now(): number
  newId(): string
  /** Reaches Kalshi. */
  ask: typeof fetch
}

/** A key of Kalshi's practice exchange is another thing and is not taken here. */
const EXCHANGE = "kalshi"

/** Work on the rows of whoever asks. Postgres refuses every other tenant's. */
const withOwn = <T>(
  viewer: Viewer,
  db: Db,
  work: (scope: AccountScope) => Promise<T>
): Promise<T> =>
  withAccount({ ...viewer, accountId: tenantOf(viewer) }, work, db)

/** What is saved for whoever asks, without a part of the key itself. */
export async function readKalshiKey({
  viewer,
  openDb,
  env,
}: Pick<
  KalshiKeyTools,
  "viewer" | "openDb" | "env"
>): Promise<KalshiKeyReading> {
  const isOwner = isSuperUser(viewer)
  const db = await openDb()
  const saved = db
    ? (await withOwn(viewer, db, listConnections)).find(
        ({ exchange, state }) => exchange === EXCHANGE && state !== "revoked"
      )
    : undefined
  return {
    key: saved
      ? {
          type: saved.keyType,
          hint: saved.keyHint,
          trades: canTrade(saved.scopes),
          subaccount: saved.subaccount,
          addedTs: saved.addedTs,
          workedTs: saved.checkedTs,
          isRefused: saved.state === "failing",
        }
      : null,
    lacks: !db ? "database" : readLock(env) ? null : "lock",
    lockSetting: isOwner ? LOCK_SETTING : null,
    usesServerKey: isOwner && Boolean(env.KALSHI_API_KEY_ID?.trim()),
  }
}

/** A step that reads what the person gave, and the word for what is wrong with it. */
function given<T>(reason: string, work: () => T): Answer<T> {
  try {
    return yes(work())
  } catch (error) {
    if (error instanceof CredentialError) return no(400, reason, error.message)
    throw error
  }
}

/** The two halves that Kalshi needs, or what is wrong with one of the three fields. */
function read({
  keyId,
  privateKey,
  publicKey,
}: KeyGiven): Answer<KalshiCredentials> {
  const id = given("bad_key_id", () => readKeyId(keyId))
  if (!id.ok) return id
  const key = given("bad_private_key", () => readPrivateKey(privateKey))
  if (!key.ok) return key
  if (publicKey.trim() !== "") {
    const other = given("bad_public_key", () => readPublicKey(publicKey))
    if (!other.ok) return other
    if (!isPair(key.value, other.value))
      return no(
        400,
        "bad_public_key",
        "This public key does not belong to this private key. Use the two files of one pair, or leave this empty."
      )
  }
  return yes({ keyId: id.value, privateKey: key.value })
}

/** Asks Kalshi. Reads and nothing else: no order, also not a small one. */
async function check(
  tools: KalshiKeyTools,
  asked: KeyGiven
): Promise<
  Answer<{ credentials: KalshiCredentials; scopes: string[]; facts: KeyFacts }>
> {
  const key = read(asked)
  if (!key.ok) return key
  const credentials = key.value
  const said = await checkKey(credentials, tools.ask)
  if (said.outcome === "unsure") return no(503, "not_checked", said.why)
  if (said.outcome === "refused") return no(400, "refused", said.why)
  return yes({
    credentials,
    scopes: said.scopes,
    facts: {
      type: typeOfKey(credentials.privateKey),
      hint: shortKeyId(credentials.keyId),
      trades: canTrade(said.scopes),
      subaccount: said.subaccount,
    },
  })
}

/** Says whether a key works and what it can do. Saves nothing. */
export async function testKalshiKey(
  tools: KalshiKeyTools,
  asked: KeyGiven
): Promise<Answer<KalshiKeyAnswer>> {
  const checked = await check(tools, asked)
  return checked.ok
    ? yes({ checked: checked.value.facts, now: await readKalshiKey(tools) })
    : checked
}

const NO_DATABASE = no(
  503,
  "no_database",
  "This server has no database, so it cannot keep a key. Your key was not saved."
)
const IN_USE = no(
  409,
  "in_use",
  "A bot trades with this key. Put the bot away first, so that none of its orders is left alone. Nothing was changed."
)

/** Puts `next` in the place of the one key. Null takes it away. */
async function put(
  tools: KalshiKeyTools,
  db: Db,
  next: NewConnection | null
): Promise<Answer<null>> {
  try {
    await withOwn(tools.viewer, db, (scope) =>
      setOnlyConnection(scope, EXCHANGE, next)
    )
    return yes(null)
  } catch (error) {
    if (error instanceof KeyInUseError) return IN_USE
    throw error
  }
}

/** Checks a key with Kalshi and keeps it only when it works. The one before it is forgotten then. */
export async function saveKalshiKey(
  tools: KalshiKeyTools,
  asked: KeyGiven
): Promise<Answer<KalshiKeyAnswer>> {
  const lock = readLock(tools.env)
  if (!lock)
    return no(
      503,
      "no_lock",
      "This server has no lock for keys yet, so it cannot keep one. Your key was not saved."
    )
  const db = await tools.openDb()
  if (!db) return NO_DATABASE
  const checked = await check(tools, asked)
  if (!checked.ok) return checked
  const { credentials, scopes, facts } = checked.value
  const id = tools.newId()
  const now = tools.now()
  const place = {
    accountId: tenantOf(tools.viewer),
    ...{ id, exchange: EXCHANGE },
  } as const
  const done = await put(tools, db, {
    ...{ id, exchange: EXCHANGE, keyName: "Kalshi", scopes },
    subaccount: facts.subaccount,
    encryptedKey: lockKey(lock, place, credentials),
    ...{ keyType: facts.type, keyHint: facts.hint },
    ...{ addedTs: now, checkedTs: now },
  })
  return done.ok
    ? yes({ checked: facts, now: await readKalshiKey(tools) })
    : done
}

/** Forgets the key for good. At Kalshi it goes on until the person deletes it there. */
export async function removeKalshiKey(
  tools: KalshiKeyTools
): Promise<Answer<KalshiKeyAnswer>> {
  const db = await tools.openDb()
  if (!db) return NO_DATABASE
  const done = await put(tools, db, null)
  return done.ok
    ? yes({ checked: null, now: await readKalshiKey(tools) })
    : done
}
