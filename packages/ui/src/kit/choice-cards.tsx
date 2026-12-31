"use client"

import * as React from "react"

import { Explain } from "@ktrader/ui/kit/explain"
import { cn } from "@ktrader/ui/lib/utils"

export interface ChoiceCard<T extends string> {
  value: T
  label: string
  /** One line that says what it means. */
  detail: string
}

/**
 * Pick one of a few when each needs a line of its own. The browser's own radio
 * buttons, so the arrow keys work and a form reader says "1 of 2".
 */
export function ChoiceCards<T extends string>({
  label,
  hint,
  choices,
  value,
  onChange,
  disabled,
  className,
}: {
  label: string
  hint?: React.ReactNode
  choices: readonly ChoiceCard<T>[]
  value: T
  onChange: (value: T) => void
  disabled?: boolean
  className?: string
}) {
  const id = React.useId()
  return (
    <fieldset
      disabled={disabled}
      // The legend also holds the icon, which is no part of the name.
      aria-labelledby={`${id}-label`}
      aria-describedby={hint ? `${id}-hint` : undefined}
      className={cn("grid min-w-0 gap-1.5", className)}
    >
      <legend className="mb-1.5 text-ui font-medium text-soft">
        <span className="flex items-center gap-1">
          <span id={`${id}-label`}>{label}</span>
          {hint && <Explain about={label}>{hint}</Explain>}
        </span>
      </legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {choices.map((choice) => (
          <label
            key={choice.value}
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors duration-150 hover:bg-muted has-checked:border-foreground has-focus-visible:ring-3 has-focus-visible:ring-ring/50 has-disabled:cursor-not-allowed has-disabled:opacity-60 has-disabled:hover:bg-transparent"
          >
            <input
              type="radio"
              name={id}
              value={choice.value}
              checked={choice.value === value}
              onChange={() => onChange(choice.value)}
              aria-labelledby={`${id}-${choice.value}`}
              aria-describedby={`${id}-${choice.value}-detail`}
              className="mt-0.5 size-4 shrink-0 accent-foreground outline-none"
            />
            <span className="grid min-w-0 gap-0.5">
              <span
                id={`${id}-${choice.value}`}
                className="text-ui leading-5 font-medium"
              >
                {choice.label}
              </span>
              <span
                id={`${id}-${choice.value}-detail`}
                className="text-xs text-muted-foreground"
              >
                {choice.detail}
              </span>
            </span>
          </label>
        ))}
      </div>
      {hint && (
        <span id={`${id}-hint`} className="sr-only">
          {hint}
        </span>
      )}
    </fieldset>
  )
}
