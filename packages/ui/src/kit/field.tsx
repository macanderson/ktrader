"use client"

import { ChevronDownIcon } from "lucide-react"
import * as React from "react"

import { Input } from "@ktrader/ui/components/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@ktrader/ui/components/input-group"
import { Label } from "@ktrader/ui/components/label"
import { Switch } from "@ktrader/ui/components/switch"
import { Explain } from "@ktrader/ui/kit/explain"
import { cn } from "@ktrader/ui/lib/utils"

interface FieldProps {
  label: string
  /** What it does and what to type. It stands behind an icon beside the label. */
  hint?: React.ReactNode
  /** What follows from the value: "35 open days, 4 locked". */
  fact?: React.ReactNode
  /** What is wrong with the value, as a sentence. It takes the fact's place. */
  error?: string | null
  className?: string
}

/** What ties a control to its label and to the line below it. */
export interface ControlProps {
  id: string
  "aria-describedby": string | undefined
  "aria-invalid": true | undefined
}

/** A hint for whoever cannot see the icon: a screen reader reads it with the control. */
const ReadHint = ({ id, hint }: { id: string; hint: React.ReactNode }) => (
  <span id={`${id}-hint`} className="sr-only">
    {hint}
  </span>
)

/** The ids of the lines that say more about a control. While something is wrong with the value, only that counts. */
const described = (
  id: string,
  { hint, fact, error }: Pick<FieldProps, "hint" | "fact" | "error">
): string | undefined =>
  [(error ?? fact) && `${id}-note`, hint && !error && `${id}-hint`]
    .filter(Boolean)
    .join(" ") || undefined

/** A label, a control and at most one line below: what follows from the value, or what is wrong. */
export function Field({
  label,
  hint,
  fact,
  error,
  className,
  children,
}: FieldProps & { children: (control: ControlProps) => React.ReactNode }) {
  const id = React.useId()
  const note = error ?? fact
  // The icon stands beside the label and comes after the control, so that Tab gets to the control first.
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-[minmax(0,auto)_1fr] content-start gap-x-1 gap-y-1.5",
        className
      )}
    >
      <Label htmlFor={id} className="text-ui text-soft">
        {label}
      </Label>
      <div className="col-span-2 row-start-2 min-w-0">
        {children({
          id,
          "aria-describedby": described(id, { hint, fact, error }),
          "aria-invalid": error ? true : undefined,
        })}
      </div>
      {hint && (
        <div className="col-start-2 row-start-1 flex items-center">
          <Explain about={label}>{hint}</Explain>
          <ReadHint id={id} hint={hint} />
        </div>
      )}
      {note && (
        <p
          id={`${id}-note`}
          className={cn(
            "col-span-2 text-xs",
            error ? "font-medium text-destructive" : "text-muted-foreground"
          )}
        >
          {note}
        </p>
      )}
    </div>
  )
}

/** A line of text, or a day or a secret when `type` says so. */
export function TextField({
  value,
  onChange,
  type = "text",
  min,
  max,
  maxLength,
  placeholder,
  disabled,
  ...field
}: FieldProps & {
  value: string
  onChange: (value: string) => void
  /** "password": it is not shown while it is typed, and the browser does not offer to keep it. */
  type?: "text" | "date" | "password"
  /** The first and the last day to pick, as "2026-12-31". */
  min?: string
  max?: string
  maxLength?: number
  placeholder?: string
  disabled?: boolean
}) {
  return (
    <Field {...field}>
      {(control) => (
        <Input
          {...control}
          type={type}
          value={value}
          min={min}
          max={max}
          maxLength={maxLength}
          placeholder={placeholder}
          disabled={disabled}
          {...(type === "password" && {
            autoComplete: "off",
            autoCapitalize: "none",
            spellCheck: false,
            "data-1p-ignore": true,
          })}
          onChange={(event) => onChange(event.target.value)}
          className="touch-target"
        />
      )}
    </Field>
  )
}

const textOf = (value: number | null): string =>
  value === null || Number.isNaN(value) ? "" : String(value)

/** "1,000" or "12,500.50". "1,5" is none: it can mean 1.5, so nobody guesses. */
const WITH_THOUSANDS = /^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$/

/** What was typed as a number: null when nothing was, NaN when it is no number. */
export function numberOf(text: string): number | null {
  const typed = text.trim()
  if (typed === "") return null
  const number = Number(
    WITH_THOUSANDS.test(typed) ? typed.replaceAll(",", "") : typed
  )
  return Number.isFinite(number) ? number : Number.NaN
}

const isSame = (a: number | null, b: number | null): boolean =>
  a === b || (Number.isNaN(a) && Number.isNaN(b))

/**
 * A number with its unit. Empty is null, and the owner of the value says whether
 * that is allowed. Anything that is no number is NaN, which the owner has to refuse:
 * where empty means "no limit", a typing error must not mean the same.
 */
export function NumberField({
  value,
  onChange,
  unit,
  placeholder,
  disabled,
  ...field
}: FieldProps & {
  value: number | null
  onChange: (value: number | null) => void
  /** Shown after the number: "¢", "s". */
  unit?: string
  placeholder?: string
  disabled?: boolean
}) {
  // What was typed stays as typed, "1." and "abc" included, for as long as it means the value.
  const [typed, setTyped] = React.useState(() => textOf(value))
  const text = isSame(numberOf(typed), value) ? typed : textOf(value)
  return (
    <Field {...field}>
      {(control) => (
        <InputGroup className="touch-target">
          <InputGroupInput
            {...control}
            inputMode="decimal"
            autoComplete="off"
            value={text}
            placeholder={placeholder}
            disabled={disabled}
            onChange={(event) => {
              setTyped(event.target.value)
              onChange(numberOf(event.target.value))
            }}
            className="tabular-nums"
          />
          {unit && (
            <InputGroupAddon align="inline-end" aria-hidden="true">
              {unit}
            </InputGroupAddon>
          )}
        </InputGroup>
      )}
    </Field>
  )
}

export interface Choice<T extends string> {
  value: T
  label: string
  /** Choices with the same group stand together under this heading. */
  group?: string
}

/** One choice or more: something is always chosen. */
export type Choices<T extends string> = readonly [Choice<T>, ...Choice<T>[]]

function Options<T extends string>({
  choices,
}: {
  choices: readonly Choice<T>[]
}) {
  const groups = [...new Set(choices.map(({ group }) => group))]
  return groups.map((group) => {
    const options = choices
      .filter((choice) => choice.group === group)
      .map(({ value, label }) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))
    return group === undefined ? (
      options
    ) : (
      <optgroup key={group} label={group}>
        {options}
      </optgroup>
    )
  })
}

/** What `event` picked, when it is one of the choices. */
const pickedOf = <T extends string>(
  choices: readonly Choice<T>[],
  event: React.ChangeEvent<HTMLSelectElement>
): T | undefined =>
  choices.find(({ value }) => value === event.target.value)?.value

/** A list inside another control, no wider than what is chosen. Its name is only read out. */
export function InlineSelect<T extends string>({
  label,
  value,
  onChange,
  choices,
  disabled,
  className,
}: {
  label: string
  value: T
  onChange: (value: T) => void
  choices: readonly Choice<T>[]
  disabled?: boolean
  className?: string
}) {
  return (
    <span className={cn("relative inline-flex min-w-0", className)}>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const picked = pickedOf(choices, event)
          if (picked !== undefined) onChange(picked)
        }}
        className="[field-sizing:content] h-7 max-w-full min-w-0 cursor-pointer appearance-none truncate rounded-md bg-transparent pr-6 pl-2 text-base text-soft transition-colors outline-none touch-target hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-xs [&_option]:bg-background [&_option]:text-foreground"
      >
        <Options choices={choices} />
      </select>
      <ChevronDownIcon
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-1.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
    </span>
  )
}

/** Pick one of many. The browser's own list, which is the best one on a phone. */
export function SelectField<T extends string>({
  value,
  onChange,
  choices,
  disabled,
  ...field
}: FieldProps & {
  value: T
  onChange: (value: T) => void
  choices: readonly Choice<T>[]
  disabled?: boolean
}) {
  return (
    <Field {...field}>
      {(control) => (
        <div className="relative">
          <select
            {...control}
            value={value}
            disabled={disabled}
            onChange={(event) => {
              const picked = pickedOf(choices, event)
              if (picked !== undefined) onChange(picked)
            }}
            className="h-8 w-full min-w-0 appearance-none truncate rounded-lg border border-input bg-transparent py-1 pr-8 pl-2.5 text-base transition-colors outline-none touch-target focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30"
          >
            <Options choices={choices} />
          </select>
          <ChevronDownIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-muted-foreground"
          />
        </div>
      )}
    </Field>
  )
}

/** Something that is on or off, with its name beside the switch. */
export function SwitchField({
  label,
  hint,
  fact,
  error,
  checked,
  onChange,
  disabled,
  className,
}: {
  label: string
  hint?: React.ReactNode
  fact?: React.ReactNode
  /** Why it cannot be as it is. It takes the fact's place. */
  error?: string | null
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
}) {
  const id = React.useId()
  const note = error ?? fact
  return (
    <div className={cn("flex min-w-0 items-start gap-3", className)}>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        // The id goes to a hidden checkbox, which a press on the label switches. The switch itself is named here.
        aria-labelledby={`${id}-label`}
        aria-describedby={described(id, { hint, fact, error })}
        aria-invalid={error ? true : undefined}
        className="mt-0.5"
      />
      <div className="grid min-w-0 gap-0.5">
        <div className="flex items-center gap-1">
          <Label
            id={`${id}-label`}
            htmlFor={id}
            className="text-ui leading-5 font-normal"
          >
            {label}
          </Label>
          {hint && <Explain about={label}>{hint}</Explain>}
        </div>
        {hint && <ReadHint id={id} hint={hint} />}
        {note && (
          <p
            id={`${id}-note`}
            className={cn(
              "text-xs",
              error ? "font-medium text-destructive" : "text-muted-foreground"
            )}
          >
            {note}
          </p>
        )}
      </div>
    </div>
  )
}
