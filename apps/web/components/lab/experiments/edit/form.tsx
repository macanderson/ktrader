"use client"

import { Button } from "@ktrader/ui/components/button"
import { Textarea } from "@ktrader/ui/components/textarea"
import {
  Field,
  NumberField,
  SelectField,
  TextField,
} from "@ktrader/ui/kit/field"
import * as React from "react"

import { Problem } from "@/app/bot/actions"
import type { Draft, FieldSpec } from "@/lib/lab/experiments/edit/fields"

/** One field of a form, by its line in `fields.ts`. */
function LabField({
  field: { name: _, label, kind, hint, choices = [], most },
  value,
  onChange,
}: {
  field: FieldSpec
  value: string
  onChange: (value: string) => void
}) {
  const same = { label, hint }
  switch (kind) {
    case "line":
      return <TextField {...same} {...{ value, onChange }} maxLength={most} />
    case "day":
      return <TextField {...same} {...{ value, onChange }} type="date" />
    case "number":
      return (
        <NumberField
          {...same}
          value={value === "" ? null : Number(value)}
          // No number is kept as "NaN", which the form refuses.
          onChange={(number) => onChange(number === null ? "" : String(number))}
        />
      )
    case "choice":
      return (
        <SelectField
          {...same}
          {...{ onChange, choices }}
          value={value || (choices[0]?.value ?? "")}
        />
      )
    case "text":
      return (
        <Field {...same}>
          {(control) => (
            <Textarea
              {...control}
              value={value}
              maxLength={most}
              onChange={(event) => onChange(event.target.value)}
            />
          )}
        </Field>
      )
  }
}

/** The fields of a form below each other. Short ones stand side by side where there is room. */
export function LabFields({
  fields,
  draft,
  onChange,
}: {
  fields: readonly FieldSpec[]
  draft: Draft
  onChange: (draft: Draft) => void
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {fields.map((field) => (
        <div
          key={field.name}
          className={
            field.kind === "text" ? "min-w-0 sm:col-span-2" : "min-w-0"
          }
        >
          <LabField
            field={field}
            value={draft[field.name] ?? ""}
            onChange={(value) => onChange({ ...draft, [field.name]: value })}
          />
        </div>
      ))}
    </div>
  )
}

/** A form with one button, and below it what went wrong. */
export function LabForm({
  label,
  button,
  isBusy,
  problem,
  onSubmit,
  children,
}: {
  /** What a screen reader calls it. */
  label: string
  button: string
  isBusy: boolean
  problem: string | null
  onSubmit: () => void
  children?: React.ReactNode
}) {
  return (
    <form
      aria-label={label}
      aria-busy={isBusy}
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!isBusy) onSubmit()
      }}
    >
      {children}
      <div className="grid justify-items-start gap-2">
        <Button type="submit" disabled={isBusy} className="touch-target">
          {button}
        </Button>
        <Problem problem={problem} />
      </div>
    </form>
  )
}
