"use client"

/**
 * Which model answers for the agent: the provider, its key, the model and the effort. It
 * is saved with a button, unlike the other settings, because half a key is none. A key goes
 * to the server once and never comes back, so the field is empty although one is saved.
 */
import { claudeFor } from "@ktrader/agent/claude"
import { type Api, EFFORTS, type Effort } from "@ktrader/agent/provider"
import { Button } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { LoadingSteps } from "@ktrader/ui/kit/brand"
import { type ChoiceCard, ChoiceCards } from "@ktrader/ui/kit/choice-cards"
import { type Choice, SelectField, TextField } from "@ktrader/ui/kit/field"
import { cn } from "@ktrader/ui/lib/utils"
import { CheckIcon, TriangleAlertIcon } from "lucide-react"
import * as React from "react"

import {
  readAgentSettings,
  saveAgentSettings,
  testAgentSettings,
  wordsOf,
} from "@/lib/agent/client"
import {
  type AgentSettingsShown,
  EFFORT_NAMES,
  type KeyShown,
  modelOptions,
  PROVIDER_IDS,
  PROVIDER_NAMES,
  type ProviderId,
  type ProviderShown,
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
const NOT_SENT = "none"
type EffortChoice = Effort | typeof NOT_SENT

const DAY = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" })

/** What is known about the key, below its field. What to do with the field stands behind the icon. */
function keyWords({ state, savedTs }: KeyShown): {
  hint: string
  fact?: string
  error?: string
} {
  switch (state) {
    case "saved":
      return {
        fact: `A key is saved${savedTs === null ? "" : ` since ${DAY.format(savedTs)}`}`,
        hint: "Enter another one to replace it.",
      }
    case "environment":
      return {
        fact: "This server brings a key along",
        hint: "One that you enter here is used in its place.",
      }
    case "unreadable":
      return {
        error:
          "The saved key can no longer be opened, because a secret of this server has changed. Enter it again.",
        hint: "It is encrypted before it is saved, and it is never shown again.",
      }
    case "none":
      return {
        hint: "It is encrypted before it is saved, and it is never shown again.",
      }
  }
}

/** What the form holds. `key` is what was typed just now. */
interface Draft extends Omit<ProviderShown, "key"> {
  id: ProviderId
  key: string
}
const draftOf = ({ providers }: AgentSettingsShown, id: ProviderId): Draft => ({
  ...providers[id],
  id,
  key: "",
})

const isChanged = (draft: Draft, shown: AgentSettingsShown): boolean => {
  const saved = shown.providers[draft.id]
  return (
    draft.id !== shown.used ||
    draft.key !== "" ||
    draft.api !== saved.api ||
    draft.endpoint !== saved.endpoint ||
    draft.model !== saved.model ||
    draft.effort !== saved.effort
  )
}

type Status =
  { kind: "busy"; text: string } | { kind: "good" | "bad"; text: string }

export function AgentProvider() {
  const [shown, setShown] = React.useState<AgentSettingsShown | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)
  const [attempt, setAttempt] = React.useState(0)

  React.useEffect(() => {
    readAgentSettings().then(setShown, (error: unknown) =>
      setProblem(wordsOf(error))
    )
  }, [attempt])

  if (shown) return <ProviderForm shown={shown} onSaved={setShown} />
  if (problem === null)
    return (
      <div role="status" className="grid gap-4">
        <span className="sr-only">Loading the agent&apos;s settings</span>
        <Skeleton className="h-24" />
        <Skeleton className="h-16" />
      </div>
    )
  return (
    <div className="grid justify-items-start gap-3">
      <Note kind="bad">{problem}</Note>
      <Button
        variant="outline"
        className="touch-target"
        onClick={() => {
          setProblem(null)
          setAttempt(attempt + 1)
        }}
      >
        Try again
      </Button>
    </div>
  )
}

function ProviderForm({
  shown,
  onSaved,
}: {
  shown: AgentSettingsShown
  onSaved: (shown: AgentSettingsShown) => void
}) {
  const [draft, setDraft] = React.useState(() => draftOf(shown, shown.used))
  const [status, setStatus] = React.useState<Status | null>(null)
  const isBusy = status?.kind === "busy"
  const saved = shown.providers[draft.id]
  const change = (part: Partial<Draft>): void => {
    setDraft((before) => ({ ...before, ...part }))
    setStatus(null)
  }

  async function work(text: string, step: () => Promise<Status>) {
    setStatus({ kind: "busy", text })
    try {
      setStatus(await step())
    } catch (error) {
      setStatus({ kind: "bad", text: wordsOf(error) })
    }
  }
  const test = async (): Promise<Status> => {
    const { works, text } = await testAgentSettings()
    return { kind: works ? "good" : "bad", text }
  }
  /** Leaves the key as it is when none is given, and removes it for null. */
  async function save(
    { api, endpoint, model, effort }: Omit<ProviderShown, "key">,
    key: string | null | undefined
  ): Promise<void> {
    const { id } = draft
    const next = await saveAgentSettings({
      kind: "save",
      id,
      api,
      endpoint,
      model,
      effort,
      ...(key !== undefined && { key }),
    })
    onSaved(next)
    setDraft(draftOf(next, id))
  }

  return (
    <form
      className="grid gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        void work("Saving, then asking the model for one word", async () => {
          await save(draft, draft.key.trim() || undefined)
          const result = await test()
          return { ...result, text: `Saved. ${result.text}` }
        })
      }}
    >
      {shown.lacks.length > 0 && (
        <Note kind="bad">
          The agent&apos;s own server is not connected yet. Set{" "}
          {shown.lacks.join(" and ")} in the environment variables, then deploy
          again.
        </Note>
      )}
      <ChoiceCards
        label="Provider"
        choices={PROVIDERS}
        value={draft.id}
        disabled={isBusy}
        onChange={(id) => {
          setDraft(draftOf(shown, id))
          setStatus(null)
        }}
      />
      <div
        className={cn(
          "grid gap-6 sm:gap-4",
          draft.id === "other" && "sm:grid-cols-[2fr_1fr]"
        )}
      >
        <TextField
          label="Endpoint"
          hint={
            draft.id === "other"
              ? "The address from the provider's documentation."
              : `${PROVIDER_NAMES[draft.id]} is always at this address.`
          }
          placeholder="https://api.example.com/v1"
          value={draft.endpoint}
          disabled={isBusy || draft.id !== "other"}
          onChange={(endpoint) => change({ endpoint })}
        />
        {draft.id === "other" && (
          <SelectField
            label="API"
            hint="Whose way of asking it speaks."
            choices={API_CHOICES}
            value={draft.api}
            disabled={isBusy}
            onChange={(api) => change({ api })}
          />
        )}
      </div>
      <TextField
        label="API key"
        type="password"
        {...keyWords(saved.key)}
        // What is typed takes the place of a key that cannot be opened.
        {...(draft.key !== "" && { error: null })}
        placeholder={saved.key.state === "saved" ? "••••••••••••" : ""}
        value={draft.key}
        disabled={isBusy}
        onChange={(key) => change({ key })}
      />
      <div className="grid gap-6 sm:grid-cols-[2fr_1fr] sm:gap-4">
        <ModelField
          draft={draft}
          shown={shown}
          isBusy={isBusy}
          change={change}
        />
        <EffortField
          draft={draft}
          shown={shown}
          isBusy={isBusy}
          change={change}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          className="touch-target"
          disabled={isBusy || !isChanged(draft, shown)}
        >
          Save
        </Button>
        <Button
          type="button"
          variant="outline"
          className="touch-target"
          disabled={
            isBusy || isChanged(draft, shown) || saved.key.state === "none"
          }
          onClick={() => void work("Asking the model for one word", test)}
        >
          Test
        </Button>
        {saved.key.savedTs !== null && (
          <Button
            type="button"
            variant="ghost"
            className="touch-target"
            disabled={isBusy}
            onClick={() =>
              void work("Removing the key", async () => {
                // What else was changed in the form and not saved is no part of it.
                await save(saved, null)
                return { kind: "good", text: "Removed the key." }
              })
            }
          >
            Remove key
          </Button>
        )}
      </div>
      <div role="status" className="empty:hidden">
        {status &&
          (status.kind === "busy" ? (
            <p className="flex items-center gap-2 text-ui text-muted-foreground">
              <LoadingSteps />
              {status.text}
            </p>
          ) : (
            <Note kind={status.kind}>{status.text}</Note>
          ))}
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
  if (draft.id !== "anthropic")
    return (
      <TextField
        label="Model"
        hint="Its name as the provider writes it. It has to know tools."
        placeholder={
          draft.id === "openrouter" ? "maker/model" : "The model's name"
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
    draft.id === "anthropic"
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

function Note({
  kind,
  children,
}: {
  kind: "good" | "bad"
  children: React.ReactNode
}) {
  const Icon = kind === "good" ? CheckIcon : TriangleAlertIcon
  return (
    <p
      className={
        kind === "good"
          ? "flex items-start gap-2 text-ui"
          : "flex items-start gap-2 rounded-lg bg-warn-wash p-3 text-ui"
      }
    >
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}
