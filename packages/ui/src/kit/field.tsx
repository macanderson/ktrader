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
  return (
    <div className={cn("grid min-w-0 content-start gap-1.5", className)}>
      <div className="flex items-center gap-1">
        <Label htmlFor={id} className="text-ui text-soft">
          {label}
        </Label>
        {hint && <Explain about={label}>{hint}</Explain>}
      </div>
      {children({
        id,
        "aria-describedby": described(id, { hint, fact, error }),
        "aria-invalid": error ? true : undefined,
      })}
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
  )
}

/** A line of text, or a day when `type` says so. */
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
  type?: "text" | "date"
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
          onChange={(event) => onChange(event.target.value)}
          className="touch-target"
        />
      )}
    </Field>
  )
}

const textOf = (value: number | null): string =>
  value === null ? "" : String(value)

/** What was typed as a number, or null when it is none. */
const numberOf = (text: string): number | null => {
  const number = text.trim() === "" ? Number.NaN : Number(text)
  return Number.isFinite(number) ? number : null
}

/**
 * A number with its unit. Empty, or anything that is no number, is null: the
 * owner of the value says whether that is allowed.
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
  const text = numberOf(typed) === value ? typed : textOf(value)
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
  const groups = [...new Set(choices.map(({ group }) => group))]
  const option = ({ value: name, label }: Choice<T>) => (
    <option key={name} value={name}>
      {label}
    </option>
  )
  return (
    <Field {...field}>
      {(control) => (
        <div className="relative">
          <select
            {...control}
            value={value}
            disabled={disabled}
            onChange={(event) => {
              const picked = choices.find(
                (choice) => choice.value === event.target.value
              )
              if (picked) onChange(picked.value)
            }}
            className="h-8 w-full min-w-0 appearance-none truncate rounded-lg border border-input bg-transparent py-1 pr-8 pl-2.5 text-base transition-colors outline-none touch-target focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30"
          >
            {groups.map((group) =>
              group === undefined ? (
                choices
                  .filter((choice) => choice.group === undefined)
                  .map(option)
              ) : (
                <optgroup key={group} label={group}>
                  {choices
                    .filter((choice) => choice.group === group)
                    .map(option)}
                </optgroup>
              )
            )}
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
