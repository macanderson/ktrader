"use client"

import type {
  BotVersion,
  ReadyVersion,
  StrategyPicks,
} from "@ktrader/core/release"
import { planFor } from "@ktrader/core"
import { isMoving } from "@ktrader/core/release"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import { SelectField } from "@ktrader/ui/kit/field"
import { Panel } from "@ktrader/ui/kit/panel"
import { cn } from "@ktrader/ui/lib/utils"
import { ArrowUpCircleIcon, TriangleAlertIcon } from "lucide-react"
import * as React from "react"

import type { ScoreBook } from "@/app/strategies/picked"
import { Problems } from "@/components/held-back"
import { PickedStrategies } from "@/components/strategies/confirm"

import { NotNow, Problem, type SendCommand, useSend, Words } from "./actions"
import type { BotReading } from "./api"
import {
  BACK_WORDS,
  lookProblem,
  MOVE_WORDS,
  type NewStrategy,
  pickWords,
  releaseNews,
  strategiesToPick,
  versionWords,
} from "./release"
import { SIDES } from "./side"

interface Told {
  reading: BotReading
  now: number
  onCommand: SendCommand
}

const KEEP = "keep"
const NO_PICKS: StrategyPicks = { paper: null, real: null }

/** The notice above the status, and the window behind its button. Shows nothing while there is nothing new. */
export function NewVersion({
  reading,
  now,
  onCommand,
  scores,
}: Told & {
  /** Null until they have been read. */
  scores: ScoreBook | null
}) {
  const { release } = reading
  const [isOpen, setOpen] = React.useState(false)
  // What the window was opened with. The page reads on, and another version that arrives
  // meanwhile must not be the one that the owner's click moves to.
  const [offer, setOffer] = React.useState<{
    version: ReadyVersion
    strategies: NewStrategy[]
  } | null>(null)
  const [picks, setPicks] = React.useState<StrategyPicks>(NO_PICKS)
  const { isSending, problem, send, forget } = useSend(onCommand, () =>
    setOpen(false)
  )
  const news = releaseNews(release, now)
  const version = offer?.version ?? null
  const strategies = offer?.strategies ?? []
  const picked = pickWords(picks.paper, picks.real)
  const pick = (side: keyof StrategyPicks, label: string) => (
    <SelectField
      label={label}
      value={picks[side] ?? KEEP}
      onChange={(id) => setPicks({ ...picks, [side]: id === KEEP ? null : id })}
      choices={[
        { value: KEEP, label: "Keep the one it has" },
        ...strategies.map(({ id, name }) => ({ value: id, label: name })),
      ]}
    />
  )
  return (
    <>
      <div aria-live="polite" className={cn(!news && "sr-only")}>
        {news && (
          <section
            aria-label="New version"
            className={cn(
              "flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl px-4 py-3 text-ui",
              news.isProblem ? "bg-warn-wash" : "border bg-card"
            )}
          >
            <div className="flex min-w-0 flex-1 basis-72 gap-3">
              {news.isProblem ? (
                <TriangleAlertIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-warn"
                />
              ) : (
                <ArrowUpCircleIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
              )}
              <div className="grid max-w-[75ch] gap-0.5">
                <p className="font-semibold">{news.title}</p>
                <p className="text-soft">{news.lines.join(" ")}</p>
              </div>
            </div>
            {news.button !== null && release?.ready && (
              <Button
                onClick={() => {
                  const { ready } = release
                  if (!ready) return
                  forget()
                  setPicks(NO_PICKS)
                  setOffer({
                    version: ready,
                    strategies: strategiesToPick(release),
                  })
                  setOpen(true)
                }}
                className="touch-target"
              >
                {news.button}
              </Button>
            )}
          </section>
        )}
      </div>
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (next || !isSending) setOpen(next)
        }}
      >
        {version && (
          <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>Move to the new version</DialogTitle>
              <Words lines={MOVE_WORDS} />
            </DialogHeader>
            <section aria-label="What is new" className="grid gap-2">
              <h3 className="text-sm font-semibold">What is new</h3>
              <ul className="grid list-disc gap-1 pl-5 text-sm wrap-anywhere text-soft">
                {version.changes.map((change, n) => (
                  // Two changes can have the same title.
                  <li key={`${n} ${change}`}>{change}</li>
                ))}
              </ul>
              {version.count > version.changes.length && (
                <p className="text-sm text-muted-foreground tabular-nums">
                  And {version.count - version.changes.length} more.
                </p>
              )}
            </section>
            {strategies.length > 0 && (
              <section aria-label="Strategies" className="grid gap-3">
                <h3 className="text-sm font-semibold">
                  {strategies.length === 1
                    ? "A new strategy version comes with it"
                    : `${strategies.length} new strategy versions come with it`}
                </h3>
                <ul className="grid gap-1 text-sm text-soft">
                  {strategies.map(({ id, name, note }) => (
                    <li key={id}>
                      <strong className="font-medium text-foreground">
                        {name}.
                      </strong>{" "}
                      {note}
                    </li>
                  ))}
                </ul>
                <div className="grid gap-3 sm:grid-cols-2">
                  {pick("paper", "Strategy on paper")}
                  {pick("real", "Strategy with real money")}
                </div>
                {picked !== null && (
                  <p className="text-sm font-medium">{picked}</p>
                )}
                {SIDES.map(({ value: side, label }) => {
                  const rule = findVersion(picks[side] ?? "")?.rule
                  return (
                    rule && (
                      <div key={side} className="grid gap-2">
                        <h4 className="text-sm font-medium">{label}</h4>
                        <PickedStrategies
                          plan={planFor(rule)}
                          scores={scores}
                        />
                      </div>
                    )
                  )
                })}
              </section>
            )}
            <Problem problem={problem} />
            <DialogFooter>
              <NotNow />
              <Button
                disabled={isSending}
                onClick={() =>
                  void send({
                    kind: "move",
                    commit: version.commit,
                    strategies: picks,
                  })
                }
                className="touch-target"
              >
                {isSending ? "Asking the server" : "Move both bots"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  )
}

/** Which version trades, and the way back to the one before. Nothing for a server that does not say. */
export function VersionPanel({ reading, now, onCommand }: Told) {
  const { release } = reading
  const [isOpen, setOpen] = React.useState(false)
  // As above: the version that the window was opened with.
  const [target, setTarget] = React.useState<BotVersion | null>(null)
  const { isSending, problem, send, forget } = useSend(onCommand, () =>
    setOpen(false)
  )
  if (!release) return null
  const { current, ready, previous } = release
  const trouble = lookProblem(release, now)
  const rows = [
    ["Trades now", versionWords(current)],
    ["Ready", ready ? versionWords(ready) : "Nothing newer"],
    ["Before", previous ? versionWords(previous) : "No longer on the server"],
  ] as const
  return (
    <Panel
      title="Version"
      explain="New versions reach the server by themselves. You decide when the bots move to one."
      action={
        previous && (
          <Button
            variant="outline"
            disabled={isMoving(release.move, now)}
            onClick={() => {
              forget()
              setTarget(previous)
              setOpen(true)
            }}
            className="touch-target"
          >
            Go back
          </Button>
        )
      }
    >
      <div className="grid gap-3">
        <Problems problems={trouble === null ? [] : [trouble]} />
        <dl className="divide-y rounded-xl border bg-card px-4 text-ui">
          {rows.map(([name, value]) => (
            <div
              key={name}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3"
            >
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (next || !isSending) setOpen(next)
        }}
      >
        {target && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Go back to the version before</DialogTitle>
              <Words lines={BACK_WORDS} />
            </DialogHeader>
            <Problem problem={problem} />
            <DialogFooter>
              <NotNow />
              <Button
                disabled={isSending}
                onClick={() =>
                  void send({
                    kind: "move",
                    commit: target.commit,
                    strategies: NO_PICKS,
                  })
                }
                className="touch-target"
              >
                {isSending ? "Asking the server" : "Go back"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </Panel>
  )
}
