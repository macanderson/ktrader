"use client"

import { SelectField, TextField } from "@ktrader/ui/kit/field"
import Link from "next/link"
import * as React from "react"

import { experimentPath } from "@/lib/lab/experiments/address"
import {
  draftAfter,
  idOf,
  registerInput,
} from "@/lib/lab/experiments/edit/commands"
import {
  type Draft,
  IDENTITY,
  PLAN,
  WORDS,
} from "@/lib/lab/experiments/edit/fields"
import type {
  ExperimentsPage,
  ShortExperiment,
  WholeExperiment,
} from "@/server/capabilities/experiments-read"

import { LabFields, LabForm } from "./form"
import { sendCapability, useChange } from "./send"

type Beside = Pick<ShortExperiment, "id" | "title">

/** As many as `experiments_list` gives at once. */
const MOST = 100

/** Every experiment on a subject, without the lines of the old record. Null when the server does not say. */
async function onSubject(subject: string): Promise<Beside[] | null> {
  const all: Beside[] = []
  let cursor: string | null = null
  do {
    const asked: Record<string, unknown> = { subject, most: MOST }
    if (cursor !== null) asked.before = cursor
    const answer = await sendCapability("experiments_list", asked)
    if (!answer.ok) return null
    const page = answer.value as ExperimentsPage
    all.push(...page.experiments)
    cursor = page.older
  } while (cursor !== null)
  return all
}

const NEW_SUBJECT = ""

/**
 * The form of a new experiment: `/lab/experiments/new`. The registry takes one only when
 * whoever sends it has looked at the others on its subject. So when there are any, the form
 * shows them once and asks whether this one is another test.
 */
export function NewExperiment({
  subjects,
  follows,
}: {
  subjects: readonly string[]
  /** The one that this continues on new days. */
  follows: WholeExperiment | null
}) {
  const { change, setProblem, ...state } = useChange(false)
  const [draft, setDraft] = React.useState<Draft>(() =>
    follows ? draftAfter(follows) : {}
  )
  const [beside, setBeside] = React.useState<Beside[] | null>(null)
  const set = (name: string) => (value: string) => {
    setDraft((before) => ({ ...before, [name]: value }))
    if (name === "subject") setBeside(null)
  }
  const title = draft.title ?? ""
  const id = draft.id || idOf(title)
  const subject = draft.subject ?? ""
  const isListed = subjects.includes(subject)

  async function register() {
    const ended = await change(
      "experiment_register",
      registerInput(draft, beside?.map((one) => one.id) ?? []),
      experimentPath(id)
    )
    if (ended.ok || ended.reason !== "unseen_experiments") return
    const others = await onSubject(idOf(subject))
    setBeside(others)
    setProblem(
      others === null
        ? "The server did not say which experiments there are on this subject. Try again."
        : null
    )
  }

  return (
    <LabForm
      {...state}
      label="New experiment"
      button={beside ? "It is another test, register it" : "Register"}
      onSubmit={() => void register()}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Title"
          value={title}
          onChange={set("title")}
          maxLength={200}
          className="sm:col-span-2"
        />
        <TextField
          label="Short name"
          hint="The name in its address, and the one that agents use."
          value={draft.id ?? ""}
          onChange={set("id")}
          placeholder={idOf(title)}
          maxLength={80}
        />
        <SelectField
          label="Subject"
          hint="The thing under test. Experiments of one kind share it."
          value={isListed ? subject : NEW_SUBJECT}
          onChange={set("subject")}
          choices={[
            { value: NEW_SUBJECT, label: "A new one" },
            ...subjects.map((value) => ({ value, label: value })),
          ]}
        />
        {!isListed && (
          <TextField
            label="New subject"
            value={subject}
            onChange={set("subject")}
            maxLength={80}
            className="sm:col-span-2"
          />
        )}
      </div>
      <LabFields
        fields={[...WORDS, ...IDENTITY, ...PLAN]}
        draft={draft}
        onChange={setDraft}
      />
      {beside && (
        <section role="status" className="rounded-xl border bg-card px-4 py-4">
          <h3 className="font-semibold">Others on this subject</h3>
          <p className="mt-1 text-ui">
            Look at them first. Nobody has to test the same thing twice.
          </p>
          <ul className="mt-2 grid gap-1 text-ui">
            {beside.map((one) => (
              <li key={one.id} className="break-words">
                <Link
                  href={experimentPath(one.id)}
                  target="_blank"
                  className="rounded-md underline underline-offset-4 touch-target"
                >
                  {one.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </LabForm>
  )
}
