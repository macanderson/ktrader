/**
 * Who is looking, what they may do, and where the owner's keys are. Server only.
 * `tenant.ts` says whose data that is.
 */
import { tenantOf } from "./tenant"

export interface Viewer {
  readonly userId: string
  /** `owner` is the super user, and there is one. Everybody else is a member. */
  readonly role: "owner" | "member"
  /** The tenant. Only the super user may come without one: `tenantOf`. */
  readonly accountId?: string
}

/** Somebody at work for an account. The account comes from the session, never from an address or a request body. */
export interface AccountViewer extends Viewer {
  readonly accountId: string
}

const OWNER: Viewer = { userId: "owner", role: "owner" }

/**
 * The super user, for work that runs by itself: a job, the bot, a script. It says nothing
 * about a request. Who sent that is for `app/owner.ts` of the web app to find out, and
 * `scripts/check-tenants.mjs` fails on a route or a page that asks here.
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

/** What the super user is called. A member's name is in `user_profiles`: `readOwnProfile`. */
export function getProfile(viewer: Viewer): Promise<Profile> {
  return Promise.resolve(viewer.role === "owner" ? OWNER_PROFILE : { name: "" })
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
  /** Trading what the super user shared, on a page of its own. The super user has every bot instead. */
  | "shared_strategies"
  /**
   * The super user's alone: research, experiments, strategies that are not shared, coding
   * sessions, scheduled jobs, Shepherd, and how the system does. Never give it to a member.
   */
  | "system"

const ALLOWED: Record<Viewer["role"], readonly Feature[]> = {
  owner: [
    "live",
    "journal",
    "backtest",
    "practice_bot",
    "real_money",
    "system",
  ],
  // Kalshi, Kraken and Bitstamp allow their data for the account holder's own use only.
  member: ["shared_strategies"],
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

/**
 * The owner's keys, from the environment of the process. They are read when used and never
 * kept or logged. Another tenant gets none of them, and nothing falls back to them.
 */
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
      tenantOf(viewer)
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
