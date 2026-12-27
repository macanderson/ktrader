/**
 * @ktrader/core: the pure, deterministic engine.
 *
 * Nothing in this package reads a clock, a random source, the network or the
 * DOM. Every function takes its inputs as arguments, so the same code runs in
 * the browser worker, on the server and in a backtest and gives the same answer.
 */
export { normCdf, normInv, normPdf, normSf } from "./math/normal"
