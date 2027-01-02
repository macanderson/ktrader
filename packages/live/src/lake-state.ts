/**
 * How the lake is (every recorded row as Parquet in S3, asked with ClickHouse: `apps/lake`). Its server writes
 * `lake/health.json` every ten minutes: `terraform/live/lake/server/state.sh`.
 */
import { type DocumentStore, jsonDocument } from "@ktrader/db"

export interface LakeState {
  version: 1
  at: string
  /** The first UTC day of the recorders. */
  first: string
  health: { ok: boolean; problems: string[]; behindMinutes: number }
  /** The days with files of the tape in the lake. */
  loaded: { day: string; files: number; rows: number }[]
  /** The days that were counted against their raw files. */
  counted: { day: string; at: string; state: "verified" | "differs" }[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const document = jsonDocument<LakeState>("lake/health.json", (saved) =>
  isRecord(saved) &&
  saved.version === 1 &&
  typeof saved.at === "string" &&
  typeof saved.first === "string" &&
  isRecord(saved.health) &&
  Array.isArray(saved.health.problems) &&
  Array.isArray(saved.loaded) &&
  Array.isArray(saved.counted)
    ? (saved as unknown as LakeState)
    : null
)

/** Null when the lake's server has not written it, or not so that it can be read. */
export const readLakeState = async (
  store: DocumentStore
): Promise<LakeState | null> => (await document.load(store)).value
