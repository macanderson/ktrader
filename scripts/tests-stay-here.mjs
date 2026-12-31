/**
 * Set-up of the tests of apps/web and apps/bot (`setupFiles` in their vitest config).
 * A cloud session has the live keys in its environment, and turbo.json hands them on, because
 * `dev` and `build` need them. With them a test locks the app with the real key, writes to the
 * live Blob store and asks the real Kalshi. So the keys go, and a request that leaves this
 * machine fails like a network that is down. A test that needs an answer brings a stand-in.
 */
const LIVE =
  /^(AWS_|BLOB_|CRON_SECRET$|DATABASE_|KALSHI_|KTRADER_TOKEN$|OWNER_|PG|POSTGRES_|STRIPE_|VAULT_|VERCEL)/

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
