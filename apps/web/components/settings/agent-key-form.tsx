"use client"

/**
 * One key of the agent with its provider, model and effort, to add or to change. It is saved
 * with a button, unlike the other settings, because half a key is none. A key goes to the
 * server once and never comes back, so the field is empty although one is saved.
 */
import { claudeFor, DEFAULT_EFFORT, DEFAULT_MODEL } from "@ktrader/agent/claude"
import { type Api, EFFORTS, type Effort } from "@ktrader/agent/provider"
import { Button } from "@ktrader/ui/components/button"
import { type ChoiceCard, ChoiceCards } from "@ktrader/ui/kit/choice-cards"
import { type Choice, SelectField, TextField } from "@ktrader/ui/kit/field"
import * as React from "react"

import {
  type AgentSettingsAsked,
  type AgentSettingsShown,
  type CredentialShown,
  EFFORT_NAMES,
  type KeyShown,
  MOST_NAME,
  modelOptions,
  PROVIDER_IDS,
  PROVIDER_NAMES,
  type ProviderId,
} from "@/lib/agent/provider"

const DETAILS: Record<ProviderId, string> = {
  anthropic:
    "Claude. It can follow each new version by itself, and you can pick the model and the effort for each message.",
  openrouter: "One key for the models of many makers.",
  other: "Any address that speaks the API of OpenAI or of Anthropic.",
}
const PROVIDERS: readonly ChoiceCard<ProviderId>[] = PROVIDER_IDS.map((id) => ({
  value: id,
  label: PROVIDER_NAMES[id],
  detail: DETAILS[id],
}))
const API_CHOICES: readonly Choice<Api>[] = [
  { value: "openai", label: "OpenAI" },
  { value: "anthropic", label: "Anthropic" },
]
const PLACES = [
  { value: "first", label: "First" },
  { value: "last", label: "After the others" },
] as const
const NOT_SENT = "none"
type EffortChoice = Effort | typeof NOT_SENT

const DAY = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" })
const HIDDEN =
  "It is encrypted before it is saved, and it is never shown again."

/** What is known about the key, below its field. */
function keyWords(key: KeyShown | undefined): { hint: string; fact?: string } {
  return key?.state === "saved"
    ? {
        fact: `A key is saved${key.savedTs === null ? "" : ` since ${DAY.format(key.savedTs)}`}`,
        hint: "Enter another one to replace it.",
      }
    : { hint: HIDDEN }
}

/** What the form holds. `key` is what was typed just now. */
interface Draft extends Omit<CredentialShown, "id" | "key" | "refused"> {
  key: string
  place: "first" | "last"
}

/** A new key begins with what most people want there. The server sets the address of the two it knows. */
const newDraft = (provider: ProviderId): Draft => ({
  provider,
  name: "",
  api: provider === "anthropic" ? "anthropic" : "openai",
  endpoint: "",
  model:
    provider === "anthropic"
      ? DEFAULT_MODEL
      : provider === "openrouter"
        ? "~anthropic/claude-opus-latest"
        : "",
  effort: provider === "other" ? null : DEFAULT_EFFORT,
  key: "",
  place: "first",
})

export function KeyForm({
  credential,
  shown,
  isBusy,
  onSave,
  onCancel,
}: {
  /** Null for a new key. */
  credential: CredentialShown | null
  shown: AgentSettingsShown
  isBusy: boolean
  onSave: (asked: Extract<AgentSettingsAsked, { kind: "save" }>) => void
  /** Null when there is nothing to go back to. */
  onCancel: (() => void) | null
}) {
  const [draft, setDraft] = React.useState<Draft>(() => {
    if (!credential) return newDraft("anthropic")
    const { name, provider, api, endpoint, model, effort } = credential
    return {
      ...{ name, provider, api, endpoint, model, effort },
      ...{ key: "", place: "last" },
    }
  })
  const change = (part: Partial<Draft>): void =>
    setDraft((before) => ({ ...before, ...part }))
  const { provider, api, endpoint, model, effort } = draft
  const key = draft.key.trim()
  const isOfServer = credential?.key.state === "environment"
  const isComplete =
    (key !== "" ||
      (credential !== null && credential.key.state !== "unreadable")) &&
    model.trim() !== "" &&
    (provider !== "other" || endpoint.trim() !== "")
  const part = { draft, shown, isBusy, change }

  return (
    <form
      className="grid gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        onSave({
          kind: "save",
          id: credential?.id ?? null,
          name: draft.name.trim(),
          ...{ provider, api, endpoint, model, effort },
          ...(key !== "" && { key }),
          ...(credential === null && { place: draft.place }),
        })
      }}
    >
      {credential === null && (
        <ChoiceCards
          label="Provider"
          choices={PROVIDERS}
          value={provider}
          disabled={isBusy}
          onChange={(next) =>
            setDraft(({ name, place }) => ({ ...newDraft(next), name, place }))
          }
        />
      )}
      <TextField
        label="Name"
        hint="What you call this key. Empty is the name of the provider."
        placeholder={PROVIDER_NAMES[provider]}
        maxLength={MOST_NAME}
        value={draft.name}
        disabled={isBusy}
        onChange={(name) => change({ name })}
      />
      {provider === "other" && (
        <div className="grid gap-6 sm:grid-cols-[2fr_1fr] sm:gap-4">
          <TextField
            label="Endpoint"
            hint="The address from the provider's documentation."
            placeholder="https://api.example.com/v1"
            value={endpoint}
            disabled={isBusy}
            onChange={(next) => change({ endpoint: next })}
          />
          <SelectField
            label="API"
            hint="Whose way of asking it speaks."
            choices={API_CHOICES}
            value={api}
            disabled={isBusy}
            onChange={(next) => change({ api: next })}
          />
        </div>
      )}
      {!isOfServer && (
        <TextField
          label="API key"
          type="password"
          {...keyWords(credential?.key)}
          placeholder={credential?.key.state === "saved" ? "••••••••••••" : ""}
          value={draft.key}
          disabled={isBusy}
          onChange={(next) => change({ key: next })}
        />
      )}
      <div className="grid gap-6 sm:grid-cols-[2fr_1fr] sm:gap-4">
        <ModelField {...part} />
        <EffortField {...part} />
      </div>
      {credential === null && shown.credentials.length > 0 && (
        <SelectField
          label="When it is used"
          hint="You can change the order later."
          className="sm:max-w-64"
          choices={PLACES}
          value={draft.place}
          disabled={isBusy}
          onChange={(place) => change({ place })}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          className="touch-target"
          disabled={isBusy || !isComplete}
        >
          Save
        </Button>
        {onCancel && (
          <Button
            type="button"
            variant="ghost"
            className="touch-target"
            disabled={isBusy}
            onClick={onCancel}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  )
}

interface PartProps {
  draft: Draft
  shown: AgentSettingsShown
  isBusy: boolean
  change: (part: Partial<Draft>) => void
}

function ModelField({ draft, shown, isBusy, change }: PartProps) {
  if (draft.provider !== "anthropic")
    return (
      <TextField
        label="Model"
        hint="Its name as the provider writes it. It has to know tools."
        placeholder={
          draft.provider === "openrouter" ? "maker/model" : "The model's name"
        }
        value={draft.model}
        disabled={isBusy}
        onChange={(model) => change({ model })}
      />
    )
  return (
    <SelectField
      label="Model"
      hint={
        shown.isLive
          ? "The list comes from Anthropic."
          : "A short list. Every model that your key opens is here once Anthropic has accepted the key."
      }
      choices={modelOptions(shown.claudes, draft.model)}
      value={draft.model}
      disabled={isBusy}
      onChange={(model) => change({ model })}
    />
  )
}

/** Anthropic says which efforts a model takes. For any other provider all are offered, and none. */
function EffortField({ draft, shown, isBusy, change }: PartProps) {
  const known =
    draft.provider === "anthropic"
      ? claudeFor(draft.model, shown.claudes).efforts
      : null
  const choices: Choice<EffortChoice>[] = [
    ...EFFORTS.filter(
      (effort) => !known || known.includes(effort) || effort === draft.effort
    ).map((effort) => ({ value: effort, label: EFFORT_NAMES[effort] })),
    ...(known && draft.effort !== null
      ? []
      : [{ value: NOT_SENT, label: "Not sent" } as const]),
  ]
  return (
    <SelectField
      label="Effort"
      hint="How long it thinks. More costs more."
      fact={known?.length === 0 && "This model takes none"}
      choices={choices}
      value={draft.effort ?? NOT_SENT}
      disabled={isBusy || known?.length === 0}
      onChange={(effort) =>
        change({ effort: effort === NOT_SENT ? null : effort })
      }
    />
  )
}
