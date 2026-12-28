/** Folders and recorded files for tests. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"

import { readLine } from "../format"
import type { Line, LineOf } from "../format"

const made: string[] = []

/** A new empty folder. `cleanFolders` removes it. */
export function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "recorder-test-"))
  made.push(folder)
  return folder
}

/** Call it after every test. */
export function cleanFolders(): void {
  for (const folder of made.splice(0))
    rmSync(folder, { recursive: true, force: true })
}

export const linesOfText = (text: string): Line[] =>
  text
    .split("\n")
    .filter((line) => line !== "")
    .map(readLine)

/** The lines of a write-ahead file. */
export const walLines = (path: string): Line[] =>
  linesOfText(readFileSync(path, "utf8"))

/** The lines of a stored hour. */
export const packedLines = (body: Uint8Array): Line[] =>
  linesOfText(gunzipSync(body).toString("utf8"))

export const only = <T extends Line["t"]>(
  lines: readonly Line[],
  kind: T
): LineOf<T>[] => lines.filter((line): line is LineOf<T> => line.t === kind)

/** Waits until `check` holds. Fails with `what` when it never does. */
export async function until(
  check: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 10_000
): Promise<void> {
  const deadline = performance.now() + timeoutMs
  while (!(await check())) {
    if (performance.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** Everything an async source hands out, in order. */
export async function all<T>(items: AsyncIterable<T>): Promise<T[]> {
  const list: T[] = []
  for await (const item of items) list.push(item)
  return list
}
