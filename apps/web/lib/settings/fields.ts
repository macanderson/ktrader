/**
 * The kinds of field a settings page is made of, and what each kind accepts.
 * Pure, and the same on both sides: the page uses it to say what is wrong below
 * a field, and the server to refuse what no page would send.
 *
 * A new kind needs an interface here, a case in `isValid` and a renderer in
 * `components/settings/fields.tsx`. The compiler points at all three.
 */
import type { Micros } from "@ktrader/core/units"
import { DOLLAR, parseFixed } from "@ktrader/core/units"
import type { Feature } from "@ktrader/db"

/**
 * Where a choice is kept. `account` follows the person to every browser.
 * `device` stays in this browser, for what depends on the machine: its
 * loudspeaker, its permissions, its battery.
 */
export type Scope = "account" | "device"

interface Shared {
  readonly label: string
  /** One or two plain sentences below the field. */
  readonly help: string
  /** What somebody has to be allowed to use for this field. Null when everybody may. */
  readonly needs: Feature | null
}

interface Kept<K extends string> extends Shared {
  /** Its name in the browser and in the database. Never rename one: saved choices would be lost. */
  readonly key: K
  readonly scope: Scope
}

/** An amount in whole cents, typed in dollars. */
export interface MoneyField<K extends string = string> extends Kept<K> {
  readonly type: "money"
  readonly default: Micros
  readonly min: Micros
  readonly max: Micros
  /** The field may be left empty. That is kept as 0, because null in storage means "never chosen". */
  readonly mayBeEmpty?: true
}

/** A percentage with up to two digits after the point, kept as a whole number of hundredths. */
export interface PercentField<K extends string = string> extends Kept<K> {
  readonly type: "percent"
  readonly default: number
  readonly min: number
  readonly max: number
  /** What older versions saved in place of a number. */
  readonly names?: Readonly<Record<string, number>>
}

/** One of a few, each with a line that says what it means. */
export interface ChoiceField<K extends string = string> extends Kept<K> {
  readonly type: "choice"
  readonly default: string
  readonly options: readonly {
    readonly value: string
    readonly label: string
    readonly detail: string
  }[]
}

/** On or off. */
export interface SwitchField<K extends string = string> extends Kept<K> {
  readonly type: "switch"
  readonly default: boolean
  /** What the browser has to allow first. The field then says where that stands. */
  readonly permission?: "notifications"
}

/** Something to read and not to change. */
export interface InfoField extends Shared {
  readonly type: "info"
  readonly key: string
  readonly shows: "avatar" | "name" | "most_at_risk"
}

/** For what is none of the above. It brings its own control and keeps its own value, if it has one. */
export interface CustomField extends Shared {
  readonly type: "custom"
  readonly key: string
  readonly control: "theme" | "alert_test" | "agent_provider"
}

/** The kinds that hold a value in the settings. */
export type ValueField<K extends string = string> =
  MoneyField<K> | PercentField<K> | ChoiceField<K> | SwitchField<K>

export type Field<K extends string = string> =
  ValueField<K> | InfoField | CustomField

export type FieldType = Field["type"]

const CENT_OF_CASH: Micros = DOLLAR / 100

/**
 * A value from outside, a browser's storage or a request, as this setting holds
 * it. Null when it cannot be this setting.
 */
export function readValue(field: ValueField, value: unknown): unknown {
  const known =
    field.type === "percent" &&
    typeof value === "string" &&
    field.names !== undefined &&
    Object.hasOwn(field.names, value)
      ? field.names[value]
      : value
  return isValid(field, known) ? known : null
}

/** Whether a value can be this setting as it stands. */
export function isValid(field: ValueField, value: unknown): boolean {
  switch (field.type) {
    case "money":
    case "percent":
      return amountProblem(field, value) === null
    case "choice":
      return field.options.some((option) => option.value === value)
    case "switch":
      return typeof value === "boolean"
  }
}

/** A field that is typed as a number. */
export type AmountField = MoneyField | PercentField
type Bounds<F extends AmountField = AmountField> = F extends AmountField
  ? Pick<F, "type" | "min" | "max"> & { readonly mayBeEmpty?: true | undefined }
  : never

/** What one hundredth of what is typed is in storage. */
const HUNDREDTH = { money: CENT_OF_CASH, percent: 1 } as const

const WORDS = {
  money: {
    empty: "Enter an amount in dollars.",
    unclear: "Enter an amount such as 1,000 or 250.50.",
  },
  percent: {
    empty: "Enter a percentage.",
    unclear: "Enter a percentage such as 25 or 12.5.",
  },
} as const

function amountProblem(field: Bounds, value: unknown): string | null {
  if (field.mayBeEmpty && value === 0) return null
  if (typeof value !== "number" || !Number.isInteger(value))
    return WORDS[field.type].empty
  // First, because above the most a number may no longer be exact.
  if (value > field.max) return `Enter at most ${withUnit(field, field.max)}.`
  if (value % HUNDREDTH[field.type] !== 0) return "Enter whole cents."
  if (value < field.min) return `Enter at least ${withUnit(field, field.min)}.`
  return null
}

/** What was typed in a field, or the sentence that says what is wrong with it. */
export function parseAmount(
  field: Bounds,
  typed: string
): { value: number } | { problem: string } {
  const text = typed
    .trim()
    .replace(field.type === "money" ? /^\$\s*/ : /\s*%$/, "")
    .replaceAll(",", "")
  if (text === "")
    return field.mayBeEmpty
      ? { value: 0 }
      : { problem: WORDS[field.type].empty }
  if (!/^\d+(\.\d*)?$/.test(text)) return { problem: WORDS[field.type].unclear }
  let hundredths: number
  try {
    hundredths = parseFixed(text.replace(/\.$/, ""), 2)
  } catch {
    return {
      problem: /\.\d\d.*[1-9]/.test(text)
        ? "Enter at most 2 digits after the point."
        : `Enter at most ${withUnit(field, field.max)}.`,
    }
  }
  const value = hundredths * HUNDREDTH[field.type]
  // Empty is the way to say none. A typed 0 is more likely a slip.
  const problem = amountProblem({ ...field, mayBeEmpty: undefined }, value)
  return problem === null ? { value } : { problem }
}

/** A value as it is typed: "1,000", "250.50", "12.5". */
export function amountText(field: Bounds, value: number): string {
  if (field.mayBeEmpty && value === 0) return ""
  const hundredths = Math.round(value / HUNDREDTH[field.type])
  const rest = String(hundredths % 100).padStart(2, "0")
  const whole = Math.floor(hundredths / 100).toLocaleString("en-US")
  if (rest === "00") return whole
  return `${whole}.${field.type === "money" ? rest : rest.replace(/0$/, "")}`
}

const withUnit = (field: Bounds, value: number): string =>
  field.type === "money"
    ? `$${amountText(field, value)}`
    : `${amountText(field, value)}%`
