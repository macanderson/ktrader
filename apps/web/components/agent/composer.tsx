"use client"

/** Where a message to the agent is written, with the model and the effort that answer it. */
import { Button } from "@ktrader/ui/components/button"
import { Textarea } from "@ktrader/ui/components/textarea"
import { InlineSelect } from "@ktrader/ui/kit/field"
import { ArrowUpIcon, SquareIcon } from "lucide-react"

import { useSecondClick } from "@/components/agent/second-click"
import { LONGEST_MESSAGE } from "@/lib/agent/conversation"
import {
  type AgentSettingsShown,
  EFFORT_NAMES,
  panelChoice,
  answering,
  type Picked,
} from "@/lib/agent/provider"

export function Composer({
  settings,
  picked,
  onPick,
  isBusy,
  draft,
  onDraft: setDraft,
  onSend,
  onSendNow,
  onStop,
}: {
  /** Null until the server has answered. */
  settings: AgentSettingsShown | null
  picked: Picked
  onPick: (picked: Picked) => void
  isBusy: boolean
  draft: string
  onDraft: (text: string) => void
  /** While an answer runs, the message waits for its end. */
  onSend: (text: string) => void
  /** Interrupts the answer. Without a text, with the first message that waits. */
  onSendNow: (text: string) => void
  onStop: () => void
}) {
  const isEmpty = draft.trim() === ""
  const dropSecondClick = useSecondClick()
  function send(): void {
    if (isEmpty) return
    onSend(draft)
    setDraft("")
  }
  function sendNow(): void {
    onSendNow(draft)
    setDraft("")
  }
  return (
    <form
      onClickCapture={dropSecondClick}
      className="border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      {/* While an answer runs the lists are off, and what they say must still be readable. */}
      <div className="paper rounded-xl border border-input bg-card text-foreground transition-colors has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-3 has-[textarea:focus-visible]:ring-ring/50 [&_select:disabled]:text-muted-foreground [&_select:disabled]:opacity-100">
        <Textarea
          aria-label="Message to K Agent"
          placeholder={
            isBusy ? "Write the next message" : "Ask or tell K Agent something"
          }
          value={draft}
          maxLength={LONGEST_MESSAGE}
          rows={1}
          className="max-h-40 min-h-11 resize-none border-0 bg-transparent px-3 pt-2.5 shadow-none focus-visible:border-0 focus-visible:ring-0"
          onChange={({ target }) => setDraft(target.value)}
          onKeyDown={(event) => {
            // Enter also ends a word in an input method for other scripts.
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            )
              return
            event.preventDefault()
            if (isBusy && (event.ctrlKey || event.metaKey)) sendNow()
            else send()
          }}
        />
        <div className="flex items-center gap-1 p-1.5 pt-0">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            {settings && (
              <Answering
                settings={settings}
                picked={picked}
                onPick={onPick}
                isBusy={isBusy}
              />
            )}
          </div>
          {isBusy && !isEmpty && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-keyshortcuts="Control+Enter Meta+Enter"
              className="touch-target"
              onClick={sendNow}
            >
              Send now
              <kbd
                aria-hidden="true"
                className="font-sans text-xs text-muted-foreground pointer-coarse:hidden"
              >
                {shortcut()}
              </kbd>
            </Button>
          )}
          {isBusy && (
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Stop"
              title="Stop (Esc)"
              aria-keyshortcuts="Escape"
              className="touch-target"
              onClick={onStop}
            >
              <SquareIcon aria-hidden="true" />
            </Button>
          )}
          {(!isBusy || !isEmpty) && (
            <Button
              type="submit"
              size="icon"
              aria-label={isBusy ? "Add to the queue" : "Send"}
              title={isBusy ? "Add to the queue (Enter)" : undefined}
              className="touch-target disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
              disabled={isEmpty}
            >
              <ArrowUpIcon aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </form>
  )
}

/** The panel is drawn in the browser alone. */
const shortcut = (): string =>
  /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘ Enter" : "Ctrl Enter"

/** Two lists at Anthropic. Any other provider has one model and one effort, which are only named. */
function Answering({
  settings,
  picked,
  onPick,
  isBusy,
}: {
  settings: AgentSettingsShown
  picked: Picked
  onPick: (picked: Picked) => void
  isBusy: boolean
}) {
  const choice = panelChoice(settings, picked)
  if (!choice) {
    const one = answering(settings)
    if (!one) return null
    const { model, effort } = one
    return (
      <p className="truncate px-1.5 text-xs text-soft">
        {model}
        {effort !== null && `, ${EFFORT_NAMES[effort].toLowerCase()} effort`}
      </p>
    )
  }
  return (
    <>
      <InlineSelect
        label="Model"
        value={choice.model}
        choices={choice.models}
        disabled={isBusy}
        onChange={(model) => onPick({ ...picked, model })}
      />
      {choice.effort !== null && (
        <InlineSelect
          label="Effort"
          className="shrink-0"
          value={choice.effort}
          choices={choice.efforts}
          disabled={isBusy}
          onChange={(effort) => onPick({ ...picked, effort })}
        />
      )}
    </>
  )
}
