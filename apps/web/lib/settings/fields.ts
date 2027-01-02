/**
 * The kinds of field a settings page is made of, and what each kind accepts.
 * Pure, and the same on both sides: the page uses it to say what is wrong below
 * a field, and the server to refuse what no page would send.
 *
 * A new kind needs an interface here, a case in `isValid` and a renderer in
 * `components/settings/fields.tsx`. The compiler points at all three.
 */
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
  readonly shows: "avatar" | "name"
}

/** For what is none of the above. It brings its own control and keeps its own value, if it has one. */
export interface CustomField extends Shared {
  readonly type: "custom"
  readonly key: string
  readonly control:
    | "theme"
    | "alert_test"
    | "agent_keys"
    | "kalshi_key"
    | "users"
    | "own_address"
    | "sign_out_everywhere"
    | "sharing"
}

/** The kinds that hold a value in the settings. */
export type ValueField<K extends string = string> =
  ChoiceField<K> | SwitchField<K>

export type Field<K extends string = string> =
  ValueField<K> | InfoField | CustomField

export type FieldType = Field["type"]

/** Whether a value can be this setting as it stands. */
export function isValid(field: ValueField, value: unknown): boolean {
  switch (field.type) {
    case "choice":
      return field.options.some((option) => option.value === value)
    case "switch":
      return typeof value === "boolean"
  }
}
