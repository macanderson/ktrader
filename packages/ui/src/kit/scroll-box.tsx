"use client"

import * as React from "react"

import { cn } from "@ktrader/ui/lib/utils"

/** Whether a box holds more than it shows, so that it scrolls. */
export const holdsMore = ({
  scrollWidth,
  clientWidth,
  scrollHeight,
  clientHeight,
}: Pick<
  Element,
  "scrollWidth" | "clientWidth" | "scrollHeight" | "clientHeight"
>): boolean => scrollWidth > clientWidth || scrollHeight > clientHeight

const nothingToWatch = () => () => {}

/**
 * Whether the element that gets `ref` scrolls right now. It counts as scrolling
 * until it is measured, so the page as the server sends it is on the safe side.
 */
function useScrolls(): [(element: HTMLElement | null) => void, boolean] {
  const [element, setElement] = React.useState<HTMLElement | null>(null)
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      if (element === null) return nothingToWatch()
      // The box changes with the screen, and what it holds with its contents.
      const observer = new ResizeObserver(onChange)
      observer.observe(element)
      for (const child of element.children) observer.observe(child)
      return () => observer.disconnect()
    },
    [element]
  )
  const scrolls = React.useSyncExternalStore(
    subscribe,
    () => element === null || holdsMore(element),
    () => true
  )
  return [setElement, scrolls]
}

/**
 * A box that scrolls sideways when what it holds is wider than the screen, a wide
 * table on a phone for example. A keyboard has to reach what scrolls: while the
 * box scrolls it is a stop for the Tab key, and the arrow keys move it. A box that
 * shows everything is no stop, so nobody tabs through boxes that do nothing.
 *
 * @param label What is in the box, for whoever lands on it without seeing it.
 */
export function ScrollBox({
  label,
  className,
  children,
}: {
  label: string
  className?: string
  children: React.ReactNode
}) {
  const [ref, scrolls] = useScrolls()
  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      tabIndex={scrolls ? 0 : undefined}
      className={cn("relative overflow-x-auto", className)}
    >
      {children}
    </div>
  )
}
