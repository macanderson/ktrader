"use client"

/** The column of what was said. It goes along with an answer that comes in, until somebody scrolls up to read. */
import { Button } from "@ktrader/ui/components/button"
import { ArrowDownIcon } from "lucide-react"
import * as React from "react"

/** So close to the end still counts as being there. */
const NEAR = 48

export function Log({
  isBusy,
  asked,
  grown,
  children,
}: {
  isBusy: boolean
  /** How many messages the owner wrote. One more always leads to the end. */
  asked: number
  /** Changes whenever more was said. */
  grown: string
  children: React.ReactNode
}) {
  const box = React.useRef<HTMLDivElement>(null)
  const follows = React.useRef(true)
  const [isAtEnd, setAtEnd] = React.useState(true)

  const look = (): void => {
    if (!box.current) return
    const { scrollHeight, scrollTop, clientHeight } = box.current
    follows.current = scrollHeight - scrollTop - clientHeight < NEAR
    setAtEnd(follows.current)
  }
  const goToEnd = (): void => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }

  React.useLayoutEffect(() => {
    follows.current = true
  }, [asked])
  React.useLayoutEffect(() => {
    if (follows.current) goToEnd()
    else look()
  }, [asked, grown])

  // A note, more lines in the message box and the keyboard of a phone take room from the column.
  React.useEffect(() => {
    if (!box.current) return
    const observer = new ResizeObserver(() => {
      if (follows.current) goToEnd()
    })
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={box}
        role="log"
        aria-label="Conversation"
        aria-busy={isBusy}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4"
        onScroll={look}
        // A step that was opened makes the column longer without a scroll, and is there to be read.
        onClick={() => requestAnimationFrame(look)}
      >
        {children}
      </div>
      {!isAtEnd && (
        <Button
          variant="outline"
          size="icon"
          aria-label="Go to the newest"
          className="paper absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-card text-foreground shadow-sm touch-target"
          onClick={goToEnd}
        >
          <ArrowDownIcon aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}
