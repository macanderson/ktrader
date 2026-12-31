import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { useReading } from "@ktrader/ui/hooks/use-reading"

type Props = ReturnType<typeof useReading>["props"]

/** A pointer in the middle of a plot that is 100 wide. */
const pointer = (pointerType: string) =>
  ({
    pointerType,
    clientX: 50,
    currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 100 }) },
  }) as unknown as React.PointerEvent<HTMLElement>

/** What is being read after these events. Each one happens in a render of its own. */
function readAfter(...events: ((props: Props) => void)[]): string {
  function Chart() {
    const { index, props } = useReading([0, 50, 100])
    const [done, setDone] = React.useState(0)
    const next = events[done]
    if (next) {
      next(props)
      setDone(done + 1)
    }
    return <>{index === null ? "nothing" : index}</>
  }
  return renderToStaticMarkup(<Chart />)
}

describe("reading a chart with a pointer", () => {
  it("keeps the point of a tap after the finger is gone", () => {
    const finger = pointer("touch")
    const tap = [
      (props: Props) => props.onPointerDown(finger),
      (props: Props) => props.onPointerLeave(finger),
    ]
    expect(readAfter(...tap)).toBe("1")
    expect(readAfter(...tap, (props) => props.onBlur())).toBe("nothing")
  })

  it("reads nothing any more once a mouse has left, or a tap became a scroll", () => {
    const mouse = pointer("mouse")
    expect(
      readAfter(
        (props) => props.onPointerMove(mouse),
        (props) => props.onPointerLeave(mouse)
      )
    ).toBe("nothing")
    expect(
      readAfter(
        (props) => props.onPointerDown(pointer("touch")),
        (props) => props.onPointerCancel()
      )
    ).toBe("nothing")
  })
})
