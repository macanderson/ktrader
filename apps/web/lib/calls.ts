import type { ContractView } from "@ktrader/core"

type Trade = Extract<ContractView["score"]["verdict"], { kind: "trade" }>

/** The contracts worth buying right now, best edge first. */
export function openCalls(
  contracts: readonly ContractView[]
): { contract: ContractView; trade: Trade }[] {
  return contracts
    .flatMap((contract) =>
      contract.score.verdict.kind === "trade"
        ? [{ contract, trade: contract.score.verdict }]
        : []
    )
    .sort((a, b) => b.trade.edge - a.trade.edge)
}
