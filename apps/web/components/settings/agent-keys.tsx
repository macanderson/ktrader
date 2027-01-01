"use client"

/**
 * The keys that pay for the agent's models, in the order in which they are used. Each row can
 * be tested, moved, changed and removed. The form of one key is in `agent-key-form.tsx`.
 */
import { claudeFor } from "@ktrader/agent/claude"
import { Badge } from "@ktrader/ui/components/badge"
import { Button } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { LoadingSteps } from "@ktrader/ui/kit/brand"
import { Explain } from "@ktrader/ui/kit/explain"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  PlusIcon,
  TriangleAlertIcon,
} from "lucide-react"
import * as React from "react"

import { KeyForm } from "@/components/settings/agent-key-form"
import {
  changeAgentSettings,
  readAgentSettings,
  testAgentKey,
  wordsOf,
} from "@/lib/agent/client"
import {
  type AgentSettingsAsked,
  type AgentSettingsShown,
  answering,
  type CredentialShown,
  EFFORT_NAMES,
  modelOptions,
  PROVIDER_NAMES,
} from "@/lib/agent/provider"

const TIME = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
})

type Status = { kind: "busy" | "good" | "bad"; text: string }
/** Which form is open: the id of a key, or "new". */
type Open = string | null
const NEW = "new"

export function AgentKeys() {
  const [shown, setShown] = React.useState<AgentSettingsShown | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)
  const [attempt, setAttempt] = React.useState(0)

  React.useEffect(() => {
    readAgentSettings().then(setShown, (error: unknown) =>
      setProblem(wordsOf(error))
    )
  }, [attempt])

  if (shown) return <KeyList shown={shown} onChanged={setShown} />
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

function KeyList({
  shown,
  onChanged,
}: {
  shown: AgentSettingsShown
  onChanged: (shown: AgentSettingsShown) => void
}) {
  const { credentials, lacks } = shown
  // Without a key the first thing to do is to enter one.
  const [open, setOpen] = React.useState<Open>(
    credentials.length === 0 ? NEW : null
  )
  const [status, setStatus] = React.useState<Status | null>(null)
  const isBusy = status?.kind === "busy"
  const first = answering(shown)

  async function work(text: string, step: () => Promise<Status>) {
    setStatus({ kind: "busy", text })
    try {
      setStatus(await step())
    } catch (error) {
      setStatus({ kind: "bad", text: wordsOf(error) })
    }
  }
  /** Asks the model of a key for one word, and reads the list again: it says when a key was refused last. */
  async function test(id: string): Promise<Status> {
    const { works, text } = await testAgentKey(id)
    onChanged(await readAgentSettings())
    return { kind: works ? "good" : "bad", text }
  }
  const save = (asked: Extract<AgentSettingsAsked, { kind: "save" }>) =>
    work("Saving, then asking the model for one word", async () => {
      const known = new Set(credentials.map(({ id }) => id))
      const next = await changeAgentSettings(asked)
      onChanged(next)
      setOpen(null)
      const id =
        asked.id ?? next.credentials.find((one) => !known.has(one.id))?.id
      if (id === undefined) return { kind: "good", text: "Saved." }
      const result = await test(id)
      return { ...result, text: `Saved. ${result.text}` }
    })
  const move = (index: number, by: 1 | -1) =>
    work("Changing the order", async () => {
      const ids = credentials.map(({ id }) => id)
      const [moved = ""] = ids.splice(index, 1)
      ids.splice(index + by, 0, moved)
      onChanged(await changeAgentSettings({ kind: "order", ids }))
      return { kind: "good", text: "Changed the order." }
    })
  const openForm = (next: Open): void => {
    setOpen(next)
    setStatus(null)
  }
  const form = (credential: CredentialShown | null) => (
    <KeyForm
      key={credential?.id ?? NEW}
      credential={credential}
      shown={shown}
      isBusy={isBusy}
      onSave={(asked) => void save(asked)}
      onCancel={
        credential === null && credentials.length === 0
          ? null
          : () => openForm(null)
      }
    />
  )

  return (
    <div className="grid gap-4">
      {lacks.length > 0 && (
        <Note kind="bad">
          The agent&apos;s own server is not connected yet. Set{" "}
          {lacks.join(" and ")} in the environment variables, then deploy again.
        </Note>
      )}
      {credentials.length > 0 && (
        <>
          <div className="flex items-center gap-1">
            <h3 className="text-ui font-medium text-soft">Keys, in order</h3>
            <Explain about="Keys, in order">
              The first key pays for every answer. When its credit is used up,
              when it is refused or when its provider is down, the next one
              steps in with its own model. A key that has credit again is used
              again by itself.
            </Explain>
          </div>
          <ol className="grid gap-3">
            {credentials.map((one, index) => (
              <li key={one.id} className="min-w-0 rounded-lg border p-4">
                {open === one.id ? (
                  form(one)
                ) : (
                  <KeyRow
                    credential={one}
                    shown={shown}
                    isFirst={one.id === first?.id}
                    isBusy={isBusy}
                    onUp={index === 0 ? null : () => void move(index, -1)}
                    onDown={
                      index === credentials.length - 1
                        ? null
                        : () => void move(index, 1)
                    }
                    onEdit={() => openForm(one.id)}
                    onTest={() =>
                      void work("Asking the model for one word", () =>
                        test(one.id)
                      )
                    }
                    onRemove={() =>
                      void work("Removing the key", async () => {
                        onChanged(
                          await changeAgentSettings({
                            kind: "remove",
                            id: one.id,
                          })
                        )
                        return { kind: "good", text: "Removed the key." }
                      })
                    }
                  />
                )}
              </li>
            ))}
          </ol>
        </>
      )}
      {open === NEW || credentials.length === 0 ? (
        <div className="rounded-lg border p-4">{form(null)}</div>
      ) : (
        <Button
          type="button"
          variant="outline"
          className="w-fit touch-target"
          disabled={isBusy}
          onClick={() => openForm(NEW)}
        >
          <PlusIcon aria-hidden="true" />
          Add a key
        </Button>
      )}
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
    </div>
  )
}

/** The model as the lists name it: "Newest Opus, now Claude Opus 5.6". */
const modelWords = (
  { provider, model }: CredentialShown,
  { claudes }: AgentSettingsShown
): string =>
  provider === "anthropic"
    ? (modelOptions(claudes, model).find(({ value }) => value === model)
        ?.label ?? claudeFor(model, claudes).name)
    : model

function KeyRow({
  credential,
  shown,
  isFirst,
  isBusy,
  onUp,
  onDown,
  onEdit,
  onTest,
  onRemove,
}: {
  credential: CredentialShown
  shown: AgentSettingsShown
  isFirst: boolean
  isBusy: boolean
  /** Null where it cannot go any further. */
  onUp: (() => void) | null
  onDown: (() => void) | null
  onEdit: () => void
  onTest: () => void
  onRemove: () => void
}) {
  const { name, provider, effort, key, refused } = credential
  const facts = [
    ...(name === PROVIDER_NAMES[provider] ? [] : [PROVIDER_NAMES[provider]]),
    modelWords(credential, shown),
    effort === null
      ? "no effort sent"
      : `${EFFORT_NAMES[effort].toLowerCase()} effort`,
  ]
  return (
    <div className="grid gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="grid min-w-0 gap-1">
          <p className="flex flex-wrap items-center gap-2 font-medium break-words">
            {name}
            {isFirst && <Badge variant="secondary">Used first</Badge>}
          </p>
          <p className="text-ui break-words text-soft">{facts.join(", ")}</p>
          {key.state === "environment" && (
            <p className="text-xs text-muted-foreground">
              This server brings the key along
            </p>
          )}
        </div>
        <div className="flex shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="touch-target"
            aria-label={`Move ${name} up`}
            disabled={isBusy || onUp === null}
            onClick={() => onUp?.()}
          >
            <ArrowUpIcon aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="touch-target"
            aria-label={`Move ${name} down`}
            disabled={isBusy || onDown === null}
            onClick={() => onDown?.()}
          >
            <ArrowDownIcon aria-hidden="true" />
          </Button>
        </div>
      </div>
      {key.state === "unreadable" ? (
        <Note kind="bad">
          This key can no longer be opened, because a secret of this server has
          changed. Edit it and enter it again.
        </Note>
      ) : (
        refused && (
          <Note kind="bad">
            Refused on {TIME.format(refused.ts)}. {refused.text}
          </Note>
        )
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          className="touch-target"
          aria-label={`Edit ${name}`}
          disabled={isBusy}
          onClick={onEdit}
        >
          Edit
        </Button>
        <Button
          type="button"
          variant="outline"
          className="touch-target"
          aria-label={`Test ${name}`}
          disabled={isBusy || key.state === "unreadable"}
          onClick={onTest}
        >
          Test
        </Button>
        {key.state !== "environment" && (
          <Button
            type="button"
            variant="ghost"
            className="touch-target"
            aria-label={`Remove ${name}`}
            disabled={isBusy}
            onClick={onRemove}
          >
            Remove
          </Button>
        )}
      </div>
    </div>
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
