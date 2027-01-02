import * as React from "react"

const DOUBLE_MS = 500
const SAME_PLACE_PX = 20

/**
 * For `onClickCapture` of a part whose buttons change places when one is pressed. The second click of
 * a double click would reach whatever lies there by then: the next message of the queue, or Stop
 * where the button to send was. It is dropped. On the same button it goes through, and with the keyboard.
 */
export function useSecondClick(): (event: React.MouseEvent) => void {
  const last = React.useRef<{
    button: Element
    x: number
    y: number
    ts: number
  } | null>(null)
  return React.useCallback((event) => {
    const button = (event.target as Element).closest("button")
    // A key presses a button without a place.
    if (!button || event.detail === 0) return
    const { clientX: x, clientY: y, timeStamp: ts } = event
    const before = last.current
    last.current = { button, x, y, ts }
    if (
      before &&
      before.button !== button &&
      ts - before.ts < DOUBLE_MS &&
      Math.hypot(x - before.x, y - before.y) < SAME_PLACE_PX
    ) {
      event.preventDefault()
      event.stopPropagation()
    }
  }, [])
}
