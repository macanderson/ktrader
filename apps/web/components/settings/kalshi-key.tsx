"use client"

/**
 * The person's own Kalshi key: what is saved, and a form to add, replace or remove it. It is
 * made for people who have never seen an API key. The owner of ktrader wants to open it up to
 * others one day, and wrote on 2 January 2027: "not professional and not for a profit but for
 * people like my mom". So every step is spelled out, and every refusal says what to do.
 *
 * The form is in `kalshi-key-form.tsx`. Nothing uses a saved key yet, and the page says so.
 */
import { Badge } from "@ktrader/ui/components/badge"
import { Button } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { LoadingSteps } from "@ktrader/ui/kit/brand"
import { Explain } from "@ktrader/ui/kit/explain"
import * as React from "react"

import { KalshiKeyForm } from "@/components/settings/kalshi-key-form"
import { Note } from "@/components/settings/note"
import { AgentProblem, wordsOf } from "@/lib/agent/client"
import {
  askKalshiKey,
  FIELD_OF,
  type KalshiKeyReading,
  type KalshiKeyShown,
  KEY_TYPE_NAMES,
  type KeyFacts,
  type KeyGiven,
  readKalshiKey,
} from "@/lib/kalshi-key"

const TIME = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
})

type Status = { kind: "busy" | "good" | "bad"; text: string }
/** What is wrong with one field of the form. */
export type FieldProblem = { field: keyof KeyGiven; text: string }

const mayWords = ({ trades, subaccount }: KeyFacts): string =>
  `${trades ? "Can read and trade" : "Can only read"}${subaccount === null ? "" : `, in subaccount ${subaccount} only`}`

export function KalshiKey() {
  const [now, setNow] = React.useState<KalshiKeyReading | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)
  const [attempt, setAttempt] = React.useState(0)

  React.useEffect(() => {
    readKalshiKey().then(setNow, (error: unknown) => setProblem(wordsOf(error)))
  }, [attempt])

  if (now) return <KeyView now={now} onChanged={setNow} />
  if (problem === null)
    return (
      <div role="status" className="grid gap-4">
        <span className="sr-only">Loading your Kalshi key</span>
        <Skeleton className="h-12" />
        <Skeleton className="h-32" />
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

function KeyView({
  now,
  onChanged,
}: {
  now: KalshiKeyReading
  onChanged: (now: KalshiKeyReading) => void
}) {
  const { key, lacks, lockSetting } = now
  const [isReplacing, setIsReplacing] = React.useState(false)
  const [status, setStatus] = React.useState<Status | null>(null)
  const [wrong, setWrong] = React.useState<FieldProblem | null>(null)
  const isBusy = status?.kind === "busy"

  async function work(text: string, step: () => Promise<string>) {
    setWrong(null)
    setStatus({ kind: "busy", text })
    try {
      setStatus({ kind: "good", text: await step() })
    } catch (error) {
      const field =
        error instanceof AgentProblem && error.reason !== null
          ? FIELD_OF[error.reason]
          : undefined
      // What is wrong with one field stands at that field.
      setWrong(field ? { field, text: wordsOf(error) } : null)
      setStatus(field ? null : { kind: "bad", text: wordsOf(error) })
    }
  }
  const check = (given: KeyGiven) =>
    work("Asking Kalshi about this key", async () => {
      const { checked } = await askKalshiKey({ kind: "check", ...given })
      return `This key works. ${checked ? `${mayWords(checked)}. ` : ""}It is not saved yet.`
    })
  const save = (given: KeyGiven) =>
    work("Asking Kalshi about this key, then saving it", async () => {
      const { now: next } = await askKalshiKey({ kind: "save", ...given })
      onChanged(next)
      setIsReplacing(false)
      return "This key works, and it is saved."
    })
  const remove = () =>
    work("Removing the key", async () => {
      onChanged((await askKalshiKey({ kind: "remove" })).now)
      return "Removed the key from ktrader. To end it for good, delete it at Kalshi too."
    })
  const show = (replacing: boolean): void => {
    setIsReplacing(replacing)
    setStatus(null)
    setWrong(null)
  }

  return (
    <div className="grid gap-4">
      <div className="flex items-start gap-1">
        <p className="text-ui text-soft">
          {now.usesServerKey
            ? "A key saved here is checked and kept, and not used yet. Your bots, the live prices and the reports go on with the key of this server."
            : "A key saved here is checked and kept, and not used yet. No bot trades with it."}
        </p>
        <Explain about="What a key is for">
          A key lets a program see your account at Kalshi without your password.
          ktrader asks Kalshi once whether your key works. It places no order.
          Saving, replacing or removing a key here changes nothing about a bot.
        </Explain>
      </div>
      {lacks !== null && (
        <Note kind="bad">
          {lacks === "database"
            ? "This server has no database, so it cannot keep a key. You can check one."
            : lockSetting === null
              ? "ktrader cannot keep a key yet, because its setup is not finished. You can check one."
              : `This server cannot keep a key yet. Set ${lockSetting} in its environment variables and start it again. You can check a key already.`}
        </Note>
      )}
      {key && (
        <div className="grid gap-4 rounded-lg border p-4">
          <SavedKey saved={key} />
          {!isReplacing && (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="touch-target"
                disabled={isBusy}
                onClick={() => show(true)}
              >
                Replace
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="touch-target"
                disabled={isBusy}
                onClick={() => void remove()}
              >
                Remove
              </Button>
            </div>
          )}
        </div>
      )}
      {(!key || isReplacing) && (
        <div className="rounded-lg border p-4">
          <KalshiKeyForm
            isBusy={isBusy}
            canSave={lacks === null}
            wrong={wrong}
            onCheck={(given) => void check(given)}
            onSave={(given) => void save(given)}
            onCancel={key ? () => show(false) : null}
          />
        </div>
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

function SavedKey({ saved }: { saved: KalshiKeyShown }) {
  const facts: [string, string][] = [
    ["Type", saved.type === null ? "Unknown" : KEY_TYPE_NAMES[saved.type]],
    ["Added", saved.addedTs === null ? "Unknown" : TIME.format(saved.addedTs)],
    [
      "Last worked",
      saved.workedTs === null ? "Never" : TIME.format(saved.workedTs),
    ],
  ]
  return (
    <div className="grid gap-3">
      <p className="flex flex-wrap items-center gap-2 font-medium">
        <span>
          Key{" "}
          <span className="font-mono">{saved.hint ?? "without a name"}</span>
        </span>
        <Badge variant="secondary">{mayWords(saved)}</Badge>
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-ui">
        {facts.map(([name, value]) => (
          <React.Fragment key={name}>
            <dt className="text-soft">{name}</dt>
            <dd className="tabular-nums">{value}</dd>
          </React.Fragment>
        ))}
      </dl>
      {saved.isRefused && (
        <Note kind="bad">
          Kalshi no longer takes this key. Make a new one at Kalshi and choose
          Replace.
        </Note>
      )}
    </div>
  )
}
