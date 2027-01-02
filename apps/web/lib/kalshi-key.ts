/**
 * A person's own Kalshi key as the settings show it and ask for it. The private key goes to the
 * server once, when it is entered, and never comes back: nothing here that the server sends has
 * a place for one.
 */
import { ask, post } from "./agent/client"

export const KEY_TYPE_NAMES = { ed25519: "Ed25519", rsa: "RSA" } as const

/** What Kalshi said about a key. */
export interface KeyFacts {
  type: keyof typeof KEY_TYPE_NAMES | null
  /** The first and the last characters of the key ID. */
  hint: string | null
  /** False: it can only look. */
  trades: boolean
  /** Kalshi lets it into this one part of the account only. Null for the whole account. */
  subaccount: number | null
}

export interface KalshiKeyShown extends KeyFacts {
  addedTs: number | null
  workedTs: number | null
  /** Kalshi has refused it since. */
  isRefused: boolean
}

export interface KalshiKeyReading {
  key: KalshiKeyShown | null
  /** Why this server can keep no key. Null when it can. */
  lacks: "lock" | "database" | null
  /** The setting with the lock, for whoever runs the server. Null for everybody else. */
  lockSetting: string | null
  /** Whether the bots and the prices of this person go on with the key that the server brings along. */
  usesServerKey: boolean
}

/** What the form holds. */
export interface KeyGiven {
  keyId: string
  privateKey: string
  /** Empty when the person has none. */
  publicKey: string
}

export type KalshiKeyAsked =
  ({ kind: "check" | "save" } & KeyGiven) | { kind: "remove" }

export interface KalshiKeyAnswer {
  /** What came of the check. Null when there was none. */
  checked: KeyFacts | null
  now: KalshiKeyReading
}

/** The most characters of one file. An RSA key of 8,192 bits has 6,400. */
export const MOST_KEY_TEXT = 7_000

/** The word of a refusal that is about one field of the form. */
export const FIELD_OF: Readonly<Record<string, keyof KeyGiven>> = {
  bad_key_id: "keyId",
  bad_private_key: "privateKey",
  bad_public_key: "publicKey",
}

export const isKalshiKeyAsked = (value: unknown): value is KalshiKeyAsked => {
  if (typeof value !== "object" || value === null) return false
  const { kind, ...given } = value as Record<string, unknown>
  if (kind === "remove") return true
  return (
    (kind === "check" || kind === "save") &&
    [given.keyId, given.privateKey, given.publicKey].every(
      (text) => typeof text === "string" && text.length <= MOST_KEY_TEXT
    )
  )
}

const ADDRESS = "/api/kalshi/key"

export const readKalshiKey = async (): Promise<KalshiKeyReading> =>
  (await (await ask(ADDRESS, { cache: "no-store" })).json()) as KalshiKeyReading

export const askKalshiKey = async (
  asked: KalshiKeyAsked
): Promise<KalshiKeyAnswer> =>
  (await (await ask(ADDRESS, post(asked))).json()) as KalshiKeyAnswer
