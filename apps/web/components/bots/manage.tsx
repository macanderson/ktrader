"use client"

import { isOldBot, type ListedBot } from "@ktrader/core/bots/list"
import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import { TextField } from "@ktrader/ui/kit/field"
import { Panel } from "@ktrader/ui/kit/panel"
import * as React from "react"

import { NotNow, Problem } from "@/app/bot/actions"
import { shareWords } from "@/app/bots/words"
import { marketName } from "@/app/strategies/markets"
import { MoreLink } from "@/components/more-link"

import { type ChangeList, useListChange } from "./change"

const Line = ({
  name,
  children,
}: {
  name: string
  children: React.ReactNode
}) => (
  <div className="flex min-h-12 items-center justify-between gap-4 py-2">
    <dt className="text-muted-foreground">{name}</dt>
    <dd className="flex min-w-0 items-center gap-3 text-right font-medium">
      {children}
    </dd>
  </div>
)

/** What the list says of one bot: its name, with real money its contract type and its share, and the way to put it away. */
export function OnTheList({
  bot,
  onChange,
}: {
  bot: ListedBot
  onChange: ChangeList
}) {
  const { side, series, share, archivedTs } = bot
  return (
    <Panel
      title="This bot"
      action={
        side === "real" && <MoreLink href="/bots">Change shares</MoreLink>
      }
    >
      <dl className="divide-y rounded-xl border bg-card px-4 text-ui">
        <Line name="Name">
          <span className="truncate">{bot.name}</span>
          <Rename bot={bot} onChange={onChange} />
        </Line>
        {series !== null && (
          <Line name="Trades only">{marketName(series)}</Line>
        )}
        {side === "real" && archivedTs === null && (
          <Line name="Share of the capital">
            <span className="figure">{shareWords(share ?? 0)}</span>
          </Line>
        )}
        {/* The first two stay: the bot's server counts on them. */}
        {!isOldBot(bot.id) && archivedTs === null && (
          <Line name="No longer needed">
            <PutAway bot={bot} onChange={onChange} />
          </Line>
        )}
      </dl>
    </Panel>
  )
}

function Rename({ bot, onChange }: { bot: ListedBot; onChange: ChangeList }) {
  const [name, setName] = React.useState<string | null>(null)
  const { isSending, problem, send, forget } = useListChange(onChange, () =>
    setName(null)
  )
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          forget()
          setName(bot.name)
        }}
        className="touch-target"
      >
        Rename
      </Button>
      <Dialog
        open={name !== null}
        onOpenChange={(next) => {
          if (!next && !isSending) setName(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename the bot</DialogTitle>
            <DialogDescription>
              Its runs and its settings stay as they are.
            </DialogDescription>
          </DialogHeader>
          <form
            id="rename"
            onSubmit={(event) => {
              event.preventDefault()
              void send({
                ...{ kind: "rename", bot: bot.id },
                name: (name ?? "").trim(),
              })
            }}
          >
            <TextField
              label="Name"
              maxLength={40}
              value={name ?? ""}
              onChange={(next) => {
                forget()
                setName(next)
              }}
            />
          </form>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              type="submit"
              form="rename"
              disabled={isSending}
              className="touch-target"
            >
              {isSending ? "Renaming" : "Rename it"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function PutAway({ bot, onChange }: { bot: ListedBot; onChange: ChangeList }) {
  const [isOpen, setOpen] = React.useState(false)
  const { isSending, problem, send, forget } = useListChange(onChange, () =>
    setOpen(false)
  )
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          forget()
          setOpen(true)
        }}
        className="touch-target"
      >
        Put away
      </Button>
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (next || !isSending) setOpen(next)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Put {bot.name} away?</DialogTitle>
            <DialogDescription>
              The bot stops and leaves the list. Its runs stay, and you find
              them below the other bots.
              {bot.side === "real" &&
                " Its share of the capital goes to the other bots with real money."}
            </DialogDescription>
          </DialogHeader>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            <Button
              disabled={isSending}
              onClick={() => void send({ kind: "put_away", bot: bot.id })}
              className="touch-target"
            >
              {isSending ? "Putting away" : "Stop and put away"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
