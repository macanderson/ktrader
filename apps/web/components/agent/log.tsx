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
  /** The conversation and its last message. Another one always leads to the end. */
  asked: string
  /** Changes whenever more was said. */
  grown: string
  children: React.ReactNode
}) {
  const box = React.useRef<HTMLDivElement>(null)
  const follows = React.useRef(true)
  /** Where the column stood when it was last looked at or moved from here. */
  const stood = React.useRef(0)
  const [isAtEnd, setAtEnd] = React.useState(true)

  const look = React.useCallback((): void => {
    if (!box.current) return
    const { scrollHeight, scrollTop, clientHeight } = box.current
    follows.current = scrollHeight - scrollTop - clientHeight < NEAR
    stood.current = scrollTop
    setAtEnd(follows.current)
  }, [])
  const goToEnd = React.useCallback((): void => {
    if (!box.current) return
    box.current.scrollTop = box.current.scrollHeight
    stood.current = box.current.scrollTop
  }, [])
  // The browser tells of a scroll a frame late, or later on a slow phone. Who scrolled up in that time reads
  // already, so the place itself is asked, and not only what `onScroll` saw.
  const goAlong = React.useCallback((): void => {
    if (!box.current) return
    if (box.current.scrollTop < stood.current) look()
    if (follows.current) goToEnd()
  }, [look, goToEnd])

  React.useLayoutEffect(() => {
    follows.current = true
    goToEnd()
  }, [asked, goToEnd])
  React.useLayoutEffect(() => {
    if (follows.current) goAlong()
    else look()
  }, [asked, grown, goAlong, look])

  // A note, more lines in the message box and the keyboard of a phone take room from the column.
  React.useEffect(() => {
    if (!box.current) return
    const observer = new ResizeObserver(goAlong)
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [goAlong])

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
