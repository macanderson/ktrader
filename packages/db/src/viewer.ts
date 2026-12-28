/**
 * Who is looking, what they may do, and where their keys are. Server only.
 *
 * There is one owner and no accounts yet, so whoever can open the app is the
 * owner. When that changes, `getViewer`, `getProfile` and `can` are the places
 * to change.
 */

export interface Viewer {
  readonly userId: string
  readonly role: "owner" | "member"
}

/** Somebody at work for an account. The account comes from the session, never from an address or a request body. */
export interface AccountViewer extends Viewer {
  readonly accountId: string
}

const OWNER: Viewer = { userId: "owner", role: "owner" }

/**
 * The only place that decides who is looking. It never asks the database, which
 * would wake up for every page view; the owner's row, which says nothing about
 * them, is written along with the first thing they save.
 */
export function getViewer(): Promise<Viewer> {
  return Promise.resolve(OWNER)
}

/** What the app calls somebody. */
export interface Profile {
  /** First and last name. */
  readonly name: string
}

const OWNER_PROFILE: Profile = { name: "Mac Anderson" }

/**
 * The only place that knows what somebody is called. With one owner everybody
 * who gets this far is the same person. With accounts it reads the viewer's own.
 */
export function getProfile(_viewer: Viewer): Promise<Profile> {
  return Promise.resolve(OWNER_PROFILE)
}

export type Feature =
  /** Live prices, odds and signals. */
  | "live"
  /** Past predictions and how they turned out. */
  | "journal"
  /** Saving rules and testing them. */
  | "backtest"
  /** Running the bot on paper or on Kalshi's demo exchange. */
  | "practice_bot"
  /** Letting the bot spend real money. */
  | "real_money"

const ALLOWED: Record<Viewer["role"], readonly Feature[]> = {
  owner: ["live", "journal", "backtest", "practice_bot", "real_money"],
  // Kalshi, Kraken and Bitstamp allow their data for the account holder's own use only.
  member: [],
}

/** The only place that decides what somebody may use. */
export function can(viewer: Viewer, feature: Feature): boolean {
  return ALLOWED[viewer.role].includes(feature)
}

/** `read` is enough for prices, `demo` trades on Kalshi's practice exchange, `trade` can spend real money. */
export type KeyPurpose = "read" | "demo" | "trade"

/** Stands for a key without containing any of it: safe to keep, send or print. */
export interface KeyHandle {
  readonly purpose: KeyPurpose
  /** Where the vault keeps it, as in the `api_credentials` table. */
  readonly vaultEntry: string
}

export interface ApiKey {
  keyId: string
  privateKey: string
}

export interface CredentialVault {
  /** Null when this person has not connected such a key. */
  find(viewer: Viewer, purpose: KeyPurpose): Promise<KeyHandle | null>
  /**
   * Lends the key to `use` and returns what that made of it, such as a signer.
   * Only accepts a handle that this vault gave out itself.
   */
  open<T>(handle: KeyHandle, use: (key: ApiKey) => T | Promise<T>): Promise<T>
}

const VARIABLES: Record<KeyPurpose, { keyId: string; privateKey: string }> = {
  read: { keyId: "KALSHI_API_KEY_ID", privateKey: "KALSHI_PRIVATE_KEY" },
  demo: {
    keyId: "KALSHI_DEMO_API_KEY_ID",
    privateKey: "KALSHI_DEMO_PRIVATE_KEY",
  },
  trade: {
    keyId: "KALSHI_TRADE_API_KEY_ID",
    privateKey: "KALSHI_TRADE_PRIVATE_KEY",
  },
}

/** The owner's keys, from the environment of the process. They are read when used and never kept or logged. */
export function environmentVault(
  env: Record<string, string | undefined> = process.env
): CredentialVault {
  const issued = new WeakSet<KeyHandle>()
  return {
    find(viewer, purpose) {
      const { keyId, privateKey } = VARIABLES[purpose]
      // With only half of a pair set there still is a handle: whoever opens it can then say which half is missing.
      if (viewer.role !== "owner" || !(env[keyId] || env[privateKey]))
        return Promise.resolve(null)
      const handle = Object.freeze({ purpose, vaultEntry: `env:${keyId}` })
      issued.add(handle)
      return Promise.resolve(handle)
    },
    async open(handle, use) {
      if (!issued.has(handle))
        throw new Error("That key was not found through this vault.")
      const { keyId, privateKey } = VARIABLES[handle.purpose]
      return await use({
        keyId: env[keyId] ?? "",
        privateKey: env[privateKey] ?? "",
      })
    },
  }
}
