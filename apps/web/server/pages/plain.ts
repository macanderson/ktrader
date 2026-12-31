/**
 * How a page's reading travels from the backend to the frontend: as JSON, with the
 * numbers that JSON has no word for. A reading that would come out as something else
 * does not compile: `readings.ts` holds every one against `Plain`.
 */

/** `T` as far as it survives `pack` and `unpack`. A date, a map, a set, a bigint or a function becomes `never`. */
export type Plain<T> = unknown extends T
  ? T
  : T extends string | number | boolean | null | undefined
    ? T
    : T extends
          | Date
          | bigint
          | symbol
          | ReadonlyMap<unknown, unknown>
          | ReadonlySet<unknown>
          | ArrayBufferView
          | ((...args: never[]) => unknown)
      ? never
      : { [K in keyof T]: Plain<T[K]> }

const NUMBER = "$number"

/** Infinity and NaN. `JSON.stringify` alone would turn them into null. */
export const pack = (value: unknown): string =>
  JSON.stringify(value, (_key, part: unknown) =>
    typeof part === "number" && !Number.isFinite(part)
      ? { [NUMBER]: String(part) }
      : part
  )

export const unpack = (text: string): unknown =>
  JSON.parse(text, (_key, part: unknown) =>
    typeof part === "object" && part !== null && NUMBER in part
      ? Number(part[NUMBER])
      : part
  )
