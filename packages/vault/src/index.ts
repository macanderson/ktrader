/**
 * @ktrader/vault: the Kalshi keys that people save in the settings, encrypted. They are for the
 * people ktrader opens up to next: family and friends of the owner, no traders by trade and no
 * paying customers ("for people like my mom"). See `docs/tenants.md`, "A person's own Kalshi key".
 *
 * Two modules on purpose. `@ktrader/vault/store` locks a key, and the web app may use it: it
 * holds only the public half of the lock. `@ktrader/vault/open` unlocks one. That takes the
 * other half, which only the bot's server has, and lint lets only `apps/bot` import it
 * (`BOT_ONLY` in `packages/eslint-config/boundaries.js`). `sealed.ts` is the form of both.
 */
export {}
