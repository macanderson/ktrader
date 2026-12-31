/** Turns `--some-flag value` into the input of a capability, by its JSON Schema. */

export interface Schema {
  type?: string | string[]
  description?: string
  enum?: unknown[]
  const?: unknown
  default?: unknown
  anyOf?: Schema[]
  oneOf?: Schema[]
  properties?: Record<string, Schema>
  required?: string[]
}

/** The input is not what the capability takes. The message says what to write. */
export class UsageError extends Error {}

const choicesOf = (schema: Schema): Schema[] =>
  [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]
    .flatMap(choicesOf)
    .concat(schema.anyOf || schema.oneOf ? [] : [schema])

/** The types that a value may have, such as "integer" or "null". */
export const typesOf = (schema: Schema): string[] => [
  ...new Set(
    choicesOf(schema).flatMap(({ type, enum: values, const: only }) =>
      type !== undefined
        ? [type].flat()
        : values || only !== undefined
          ? ["string"]
          : []
    )
  ),
]

/** "minSecondsToClose" is written --min-seconds-to-close. */
export const flagOf = (name: string): string =>
  `--${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`

function valueOf(flag: string, text: string, schema: Schema): unknown {
  const types = typesOf(schema)
  if (text === "none" && types.includes("null")) return null
  if (types.includes("boolean") && (text === "true" || text === "false"))
    return text === "true"
  if (types.includes("string") && !types.includes("object")) return text
  try {
    const value: unknown = JSON.parse(text)
    return value
  } catch {
    throw new UsageError(
      `${flag} takes ${types.join(" or ")}. "${text}" is not that.${types.some((type) => type === "object" || type === "array") ? " Write it as JSON." : ""}`
    )
  }
}

export function inputFrom(
  words: readonly string[],
  schema: Schema
): Record<string, unknown> {
  const properties = Object.entries(schema.properties ?? {})
  let input: Record<string, unknown> = {}
  for (let index = 0; index < words.length; index++) {
    const word = words[index] ?? ""
    const [flag = "", ...rest] = word.split("=")
    const next = words[index + 1]
    const takeNext = (): string => {
      if (rest.length > 0) return rest.join("=")
      if (next === undefined) throw new UsageError(`${flag} needs a value.`)
      index++
      return next
    }
    if (flag === "--json") {
      const text = takeNext()
      try {
        input = { ...input, ...(JSON.parse(text) as Record<string, unknown>) }
      } catch {
        throw new UsageError("--json needs the whole input as JSON.")
      }
      continue
    }
    const known = properties.find(([name]) => flagOf(name) === flag)
    if (!known)
      throw new UsageError(
        `There is no ${flag}. ${properties.length === 0 ? "This takes nothing." : `This takes ${properties.map(([name]) => flagOf(name)).join(", ")}.`}`
      )
    const [name, property] = known
    const isSwitch =
      typesOf(property).includes("boolean") &&
      rest.length === 0 &&
      (next === undefined || next.startsWith("--"))
    input[name] = isSwitch ? true : valueOf(flag, takeNext(), property)
  }
  return input
}
