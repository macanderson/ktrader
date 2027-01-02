/** A model for the tests of this folder. Every number of it is made up: no fit gave any of them. */
import { createRegistry } from "../variables/registry"
import { ALL_SETTINGS } from "../variables/testing"
import type { VariableModel } from "./model"

export const COLUMNS = [
  "spread_v1",
  "bid_volume_v1",
  "index_move_per_s_5s_v1",
  "minute_log_odds_v1",
]

export const REGISTRY_ID = createRegistry(ALL_SETTINGS, COLUMNS).id

export const EXAMPLE: VariableModel = {
  schemaVersion: 1,
  registry: { id: REGISTRY_ID, variables: ALL_SETTINGS, columns: COLUMNS },
  asset: "KXTEST15M",
  base: { pricing: "nightly" },
  form: {
    kind: "line",
    intercept: 0.05,
    inputs: [
      {
        column: "spread_v1",
        of: "market",
        part: "raw",
        center: 10,
        scale: 4,
        clip: 3,
        weight: 0.3,
      },
      {
        column: "bid_volume_v1",
        of: "market",
        part: "value",
        center: 1,
        scale: 0.25,
        clip: 1.5,
        weight: 0.2,
      },
      {
        column: "index_move_per_s_5s_v1",
        of: "index",
        part: "raw",
        center: 0,
        scale: 0.0001,
        clip: 5,
        weight: -0.1,
      },
    ],
  },
}
