import { BITCOIN_HOURLY } from "@ktrader/kalshi/coins"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { redirect } from "next/navigation"

import { contractPath } from "@/app/trading/contracts"

/** An address that home screens and bookmarks still have: the levels are the page of their contract type now. */
export default function LevelsPage() {
  redirect(contractPath(factsOf(BITCOIN_HOURLY[0])))
}
