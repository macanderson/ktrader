import { randomUUID } from "node:crypto"

import { isBoolean, shape } from "@ktrader/db/check"

import { switchGapScan } from "../../../server/capabilities/gap-scan"
import { route } from "../../../server/http"
import { recorded } from "../../../server/record/account"
import { storageOf } from "../../../server/storage"

/**
 * Switches the gap scanner on or off. It trades on paper alone, and no bot changes. One scanner
 * runs for the whole system, so this is the super user's alone.
 */
export const POST = route(
  {
    feature: "system",
    changes: true,
    body: shape<{ isOn: boolean }>({ isOn: isBoolean }),
  },
  ({ viewer, body: { isOn } }) => {
    const tools = {
      viewer,
      store: storageOf(viewer).store,
      now: () => Date.now(),
      newId: randomUUID,
    }
    return recorded(tools, "page", "gap_scan_switch", { isOn }, () =>
      switchGapScan(tools, isOn, "the owner")
    )
  }
)
