/**
 * Recording without a server: what the scheduled jobs of the web app need.
 * See `docs/recorder-on-vercel.md`.
 */
export { readHealth } from "./health"
export type { HealthFacts, ShiftFacts, StreamFacts } from "./health"
export { nightlyOnStores, NIGHTLY_UTC_HOUR } from "./nightly"
export type { NightlyOutcome, NightlyStatus } from "./nightly"
export { LATEST_END, PACK_AFTER, packHours } from "./packer"
export type { PackedHour, PackReport } from "./packer"
export { readShiftSettings } from "./settings"
export type { ShiftSettings } from "./settings"
export { PART_EVERY, Shift } from "./shift"
export type { ShiftOptions, ShiftReport } from "./shift"
export { INDEX_STREAM, SPOT_STREAM } from "../families"
