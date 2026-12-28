/**
 * @ktrader/vault: customers' Kalshi keys, encrypted.
 *
 * Two modules on purpose. `@ktrader/vault/store` puts a key away, and the web app may
 * use it. `@ktrader/vault/open` reads one, and only the bot may import it. Lint in
 * `@ktrader/platform-tests` enforces that.
 */
export {}
