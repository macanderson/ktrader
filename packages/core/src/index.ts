/**
 * @ktrader/core: the pure, deterministic engine.
 *
 * Nothing in this package reads a clock, a random source, the network or the
 * DOM. Every function takes its inputs as arguments, so the same code runs in
 * the browser worker, on the server, in the bot and in a backtest and gives the
 * same answer.
 *
 * The shared vocabulary is exported here. Implementations are imported by path,
 * for example `@ktrader/core/pricing/fair-value`.
 */
export * from "./units"
export * from "./market"
export * from "./flow"
export * from "./score"
export * from "./rule"
export * from "./orders"
export * from "./engine"
export * from "./backtest"
export * from "./account"
export * from "./kalshi-account"
export * from "./journal"
export * from "./news"
export * from "./stream"
export * from "./bot"
export * from "./money"
export * from "./edge-track"
export * from "./activity"
export * from "./desk"
export * from "./fees"
export * from "./ticks"
export * from "./readings"
export * from "./time"
export * from "./twins"
export { normCdf, normInv, normPdf, normSf } from "./math/normal"
