import { randomUUID } from "node:crypto"

import { getDocuments } from "@ktrader/db"
import { isBoolean, shape } from "@ktrader/db/check"

import { switchGapScan } from "../../../server/capabilities/gap-scan"
import { route } from "../../../server/http"
import { recorded } from "../../../server/record/account"

/** Switches the gap scanner on or off. It trades on paper alone, and no bot changes. */
export const POST = route(
  {
    feature: "backtest",
    changes: true,
    body: shape<{ isOn: boolean }>({ isOn: isBoolean }),
  },
  ({ viewer, body: { isOn } }) => {
    const tools = {
      viewer,
      store: getDocuments(),
      now: () => Date.now(),
      newId: randomUUID,
    }
    return recorded(tools, "page", "gap_scan_switch", { isOn }, () =>
      switchGapScan(tools, isOn, "the owner")
    )
  }
)
