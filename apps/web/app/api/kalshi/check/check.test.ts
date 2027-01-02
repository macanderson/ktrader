import { generateKeyPairSync } from "node:crypto"

import { environmentVault } from "@ktrader/db/viewer"
import type { CredentialVault, Viewer } from "@ktrader/db/viewer"
import type { ConnectionReport } from "@ktrader/kalshi/check"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"
import { describe, expect, it, vi } from "vitest"

import { createCheck, whereDeployed } from "./check"
import type { CheckAnswer } from "./check"

const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = {
  userId: "someone",
  role: "member",
  accountId: "someones",
}
const where = { region: "cle1", environment: "preview" }

const KEY_ID = "0b6f4c1e-key-id-that-must-stay-here"
const PRIVATE_KEY = generateKeyPairSync("ed25519")
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()
/** The part of the key file that is the key itself. */
const SECRET = PRIVATE_KEY.split("\n")[1] ?? ""

const report: ConnectionReport = {
  signedRequest: { ok: true, status: 200, ms: 120, tier: "basic", error: null },
  permissions: ["read"],
  socket: {
    connected: true,
    status: null,
    handshakeMs: 80,
    error: null,
    delayMs: { median: 40, worst: 90, n: 12 },
  },
  channels: { ticker: { allowed: true, messages: 12, error: null } },
}

function setup({
  viewer = owner,
  env = { KALSHI_API_KEY_ID: KEY_ID, KALSHI_PRIVATE_KEY: PRIVATE_KEY },
  connect = () => Promise.resolve(report),
}: {
  viewer?: Viewer
  env?: Record<string, string | undefined>
  connect?: (credentials: KalshiCredentials) => Promise<ConnectionReport>
} = {}) {
  const real = environmentVault(env)
  const vault = {
    find: vi.fn<CredentialVault["find"]>((...asked) => real.find(...asked)),
    open: vi.fn((handle, use) =>
      real.open(handle, use)
    ) as CredentialVault["open"],
  }
  const tried = vi.fn(connect)
  const check = createCheck({
    viewer: () => Promise.resolve(viewer),
    vault,
    connect: tried,
    where,
  })
  return { check, vault, tried }
}

const read = async (response: Response) => {
  const text = await response.text()
  return { text, answer: JSON.parse(text) as CheckAnswer }
}

describe("checking the Kalshi key", () => {
  it("turns away whoever may not see live prices, before any key is looked for", async () => {
    const { check, vault, tried } = setup({ viewer: member })
    const response = await check()
    expect(response.status).toBe(403)
    expect(await response.text()).toBe("")
    expect(vault.find).not.toHaveBeenCalled()
    expect(tried).not.toHaveBeenCalled()
  })

  it("asks the vault for the key that reads prices, never for one that trades", async () => {
    const { check, vault } = setup()
    await check()
    expect(vault.find.mock.calls).toEqual([[owner, "read"]])
  })

  it("reports how the connection went, where the key is kept and what kind it is", async () => {
    const { check, tried } = setup()
    const response = await check()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const { answer } = await read(response)
    expect(answer).toEqual({
      ...where,
      entry: "env:KALSHI_API_KEY_ID",
      key: "ed25519",
      ...report,
    })
    // Kalshi was tried with the key from the vault.
    expect(tried).toHaveBeenCalledTimes(1)
    expect(tried.mock.calls[0]?.[0].keyId).toBe(KEY_ID)
    expect(tried.mock.calls[0]?.[0].privateKey.asymmetricKeyType).toBe(
      "ed25519"
    )
  })

  it("never puts any part of the key in the answer", async () => {
    const leaky = () =>
      Promise.reject(new Error(`could not sign with ${KEY_ID} ${SECRET}`))
    const half = { KALSHI_API_KEY_ID: KEY_ID }
    const damaged = { KALSHI_API_KEY_ID: KEY_ID, KALSHI_PRIVATE_KEY: "AAAA" }
    for (const options of [
      {},
      { connect: leaky },
      { env: half },
      { env: damaged },
    ]) {
      const { text } = await read(await setup(options).check())
      expect(SECRET.length).toBeGreaterThan(40)
      expect(text).not.toContain(KEY_ID)
      expect(text).not.toContain(SECRET)
      expect(text).not.toContain("PRIVATE KEY")
    }
  })

  it("says that no key is saved, and what to do, without asking Kalshi", async () => {
    const { check, tried } = setup({ env: {} })
    const response = await check()
    expect(response.status).toBe(503)
    expect((await read(response)).answer).toEqual({
      ...where,
      key: "missing",
      problem:
        "No Kalshi key for live prices is saved. Add the key ID and the private key to this deployment, then deploy it again.",
    })
    expect(tried).not.toHaveBeenCalled()
  })

  it("says which half of the key is missing", async () => {
    const { check, tried } = setup({ env: { KALSHI_API_KEY_ID: KEY_ID } })
    const response = await check()
    expect(response.status).toBe(500)
    expect((await read(response)).answer).toEqual({
      ...where,
      key: "unreadable",
      entry: "env:KALSHI_API_KEY_ID",
      problem: "The key ID is set but the private key is missing.",
    })
    expect(tried).not.toHaveBeenCalled()
  })

  it("says so when the private key cannot be read", async () => {
    const { check } = setup({
      env: { KALSHI_API_KEY_ID: KEY_ID, KALSHI_PRIVATE_KEY: "not a key!" },
    })
    const { answer } = await read(await check())
    expect(answer).toMatchObject({
      key: "unreadable",
      problem:
        "The private key is not in the format Kalshi's key file uses. Paste the whole file.",
    })
  })

  it("keeps what went wrong inside to itself", async () => {
    const { check } = setup({
      connect: () => Promise.reject(new Error("socket hang up at 10.0.0.7")),
    })
    const response = await check()
    expect(response.status).toBe(500)
    expect((await read(response)).answer).toMatchObject({
      key: "unreadable",
      problem: "The check could not be completed. Try again in a minute.",
    })
  })

  it("does not look at the environment of the process, only at the vault", async () => {
    vi.stubEnv("KALSHI_API_KEY_ID", "from-the-process")
    vi.stubEnv("KALSHI_PRIVATE_KEY", "from-the-process")
    try {
      const { check, tried } = setup()
      expect((await check()).status).toBe(200)
      expect(tried.mock.calls[0]?.[0].keyId).toBe(KEY_ID)
      expect((await setup({ env: {} }).check()).status).toBe(503)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe("which deployment answers", () => {
  it("is what Vercel says there, and our own server by the commit of its image", () => {
    expect(
      whereDeployed({ VERCEL_REGION: "cle1", VERCEL_ENV: "preview" })
    ).toEqual(where)
    expect(
      whereDeployed({ KTRADER_COMMIT: "0123", AWS_REGION: "us-east-2" })
    ).toEqual({ region: "us-east-2", environment: "production" })
    expect(whereDeployed({ AWS_REGION: "us-east-2" })).toEqual({
      region: "local",
      environment: "local",
    })
  })
})
