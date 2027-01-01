"use client"

import { Button } from "@ktrader/ui/components/button"
import { SelectField, TextField } from "@ktrader/ui/kit/field"
import { useRouter } from "next/navigation"
import * as React from "react"

import {
  ALL_EXPERIMENTS,
  ASKED_STATUSES,
  type AskedStatus,
  type ExperimentsAsked,
  type ExperimentsHome,
  experimentsPath,
} from "@/lib/lab/experiments/address"
import { STATUS_WORDS } from "@/lib/lab/experiments/words"

/** Which experiments the list shows. Every choice goes into the address, so that it can be kept and sent. */
export function ExperimentsFilter({
  asked,
  subjects,
  isPractice,
  home,
}: {
  asked: ExperimentsAsked
  subjects: readonly { subject: string; experiments: number }[]
  isPractice: boolean
  home?: ExperimentsHome
}) {
  const router = useRouter()
  const [text, setText] = React.useState(asked.text ?? "")
  const [isLoading, startTransition] = React.useTransition()
  const show = (next: Partial<ExperimentsAsked>): void =>
    startTransition(() =>
      router.push(
        experimentsPath(
          {
            ...asked,
            text: text.trim() === "" ? null : text.trim(),
            before: null,
            ...next,
          },
          isPractice,
          home
        ),
        { scroll: false }
      )
    )
  const isFiltered =
    asked.text !== null ||
    asked.subject !== null ||
    asked.status !== null ||
    asked.partOf !== null
  return (
    <form
      role="search"
      aria-label="Experiments"
      aria-busy={isLoading}
      className="mb-6 grid items-end gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,1fr)_auto]"
      onSubmit={(event) => {
        event.preventDefault()
        show({})
      }}
    >
      <TextField
        label="Text"
        value={text}
        onChange={setText}
        maxLength={200}
        placeholder="A word of the question or the result"
      />
      <SelectField
        label="Subject"
        value={asked.subject ?? ""}
        onChange={(subject) => show({ subject: subject || null })}
        choices={[
          { value: "", label: "Every subject" },
          ...subjects.map(({ subject, experiments }) => ({
            value: subject,
            label: `${subject} (${experiments})`,
          })),
        ]}
      />
      <SelectField<AskedStatus | "">
        label="State"
        value={asked.status ?? ""}
        onChange={(status) => show({ status: status || null })}
        choices={[
          { value: "", label: "Every state" },
          ...ASKED_STATUSES.map((value) => ({
            value,
            label: STATUS_WORDS[value],
          })),
        ]}
      />
      <div className="flex gap-2">
        <Button type="submit">Search</Button>
        {isFiltered && (
          <Button
            variant="ghost"
            onClick={() => {
              setText("")
              show(ALL_EXPERIMENTS)
            }}
          >
            Clear
          </Button>
        )}
      </div>
    </form>
  )
}
