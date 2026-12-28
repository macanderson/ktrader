/**
 * The sample package: one contract type with one strategy.
 *
 * It shows the shape that every package has, and it gives the engine and the bot
 * something to load where ktrader's own package is not installed. Its odds are a
 * textbook formula and have not been tested against results. Do not trade on them.
 */
import type { ContractPackage } from "../package"
import { sampleType } from "./contract-type"
import { sampleStrategy } from "./strategy"

export const contracts: ContractPackage = {
  format: 1,
  contractTypes: [sampleType],
  strategies: [sampleStrategy],
}
