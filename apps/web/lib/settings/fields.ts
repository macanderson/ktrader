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
  readonly control: "theme" | "alert_test"
}

/** The kinds that hold a value in the settings. */
export type ValueField<K extends string = string> =
  MoneyField<K> | ChoiceField<K> | SwitchField<K>

export type Field<K extends string = string> =
  ValueField<K> | InfoField | CustomField

export type FieldType = Field["type"]

const CENT_OF_CASH: Micros = DOLLAR / 100

/** Whether a value from outside, a browser's storage or a request, can be this setting. */
export function isValid(field: ValueField, value: unknown): boolean {
  switch (field.type) {
    case "money":
      return moneyProblem(field, value) === null
    case "choice":
      return field.options.some((option) => option.value === value)
    case "switch":
      return typeof value === "boolean"
  }
}

function moneyProblem(
  { min, max }: Pick<MoneyField, "min" | "max">,
  value: unknown
): string | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    return "Enter an amount in dollars."
  if (value % CENT_OF_CASH !== 0) return "Enter whole cents."
  if (value < min) return `Enter at least ${groupedMoney(min)}.`
  if (value > max) return `Enter at most ${groupedMoney(max)}.`
  return null
}

/** What was typed as an amount, or the sentence that says what is wrong with it. */
export function parseMoney(
  field: Pick<MoneyField, "min" | "max">,
  typed: string
): { value: Micros } | { problem: string } {
  const text = typed
    .trim()
    .replace(/^\$\s*/, "")
    .replaceAll(",", "")
  if (text === "") return { problem: "Enter an amount in dollars." }
  if (!/^\d+(\.\d*)?$/.test(text))
    return { problem: "Enter an amount such as 1,000 or 250.50." }
  let cents: number
  try {
    cents = parseFixed(text.replace(/\.$/, ""), 2)
  } catch {
    return {
      problem: /\.\d\d.*[1-9]/.test(text)
        ? "Enter at most 2 digits after the point."
        : `Enter at most ${groupedMoney(field.max)}.`,
    }
  }
  const value = cents * CENT_OF_CASH
  const problem = moneyProblem(field, value)
  return problem === null ? { value } : { problem }
}

/** An amount as it is typed: "1,000", "250.50". */
export function moneyText(value: Micros): string {
  const cents = Math.round(value / CENT_OF_CASH)
  const rest = cents % 100
  const whole = Math.floor(cents / 100).toLocaleString("en-US")
  return rest === 0 ? whole : `${whole}.${String(rest).padStart(2, "0")}`
}

const groupedMoney = (value: Micros): string => `$${moneyText(value)}`
