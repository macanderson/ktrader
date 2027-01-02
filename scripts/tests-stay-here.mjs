/**
 * Set-up of the tests of every package that opens a store or an account (`setupFiles` in its vitest
 * config). `.github/checks/tests-stay-here.test.mjs` says which package or name is missing.
 * A cloud session has the live keys in its environment, and turbo.json hands them on, because
 * `dev` and `build` need them. With them a test locks the app with the real key, writes to the
 * live Blob store and asks the real Kalshi. So the keys go, and a request that leaves this
 * machine fails like a network that is down. A test that needs an answer brings a stand-in.
 */
const LIVE =
  /^(AGENT_ACCESS_TOKEN$|ANTHROPIC_|AWS_|BLOB_(READ_WRITE_TOKEN|STORE_ID)$|CRON_SECRET$|DATABASE_|DOCUMENTS_BUCKET$|KALSHI_|KTRADER_(FORWARD_SECRET|TOKEN)|LAB_GITHUB_TOKEN$|NEON_|OPENROUTER_|OWNER_|PG|POSTGRES_|RECORDER_SECOND_BLOB_TOKEN$|STELLA_(TOKEN|URL)$|STREAM_TOKEN_|STRIPE_|VALKEY_AUTH_TOKEN$|VAULT_|VERCEL)/

for (const name of Object.keys(process.env))
  if (LIVE.test(name)) delete process.env[name]

const HERE = /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)$/
const real = globalThis.fetch

globalThis.fetch = async (input, init) => {
  const address = new URL(input instanceof Request ? input.url : input)
  if (/^https?:$/.test(address.protocol) && !HERE.test(address.hostname))
    throw new TypeError(
      `A test asked ${address.host}. Give it a stand-in: scripts/tests-stay-here.mjs`
    )
  return real(input, init)
}
