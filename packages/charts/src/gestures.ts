/**
 * What fingers, a mouse and keys do on a chart.
 *
 * A mouse reads where it is. Pressed and moved, it chooses what to zoom to, or moves the part
 * that is looked at. One finger reads, or moves what is zoomed. Two fingers zoom. Up and down
 * stays with the page, so a chart never catches somebody who scrolls through the chat.
 */
import type { Layout, View } from "./layout"
import type { Spot } from "./scene"
import { chosenView, zoomedView } from "./zoom"

export interface Controls {
  layout: () => Layout | null
  view: () => View | null
  /** Null: nothing is read any more. */
  read: (spot: Spot | null) => void
  step: (by: number) => void
  look: (view: View | null) => void
  /** `share`: what part of the width stays where it is. */
  zoom: (factor: number, share?: number) => void
  pan: (from: View | null, by: number) => void
}

interface Hold {
  start: Spot
  view: View | null
  moved: boolean
}

export function watchGestures(
  plot: HTMLElement,
  controls: Controls,
  signal: AbortSignal
): void {
  const fingers = new Map<number, Spot>()
  let hold: Hold | null = null
  let pinch: { far: number; view: View | null; share: number } | null = null
  let box: HTMLElement | null = null

  const spotOf = (event: MouseEvent): Spot => {
    const { left, top } = plot.getBoundingClientRect()
    return [event.clientX - left, event.clientY - top]
  }
  const shareOf = (x: number): number => {
    const area = controls.layout()?.frames[0]?.box
    return area ? Math.min(1, Math.max(0, (x - area.x) / area.width)) : 0.5
  }
  const two = (): readonly [Spot, Spot] | null => {
    const [a, b] = [...fingers.values()]
    return a && b ? [a, b] : null
  }
  const on = <Name extends keyof HTMLElementEventMap>(
    name: Name,
    listen: (event: HTMLElementEventMap[Name]) => void,
    options: AddEventListenerOptions = {}
  ) => plot.addEventListener(name, listen, { ...options, signal })

  const drop = () => {
    hold = null
    box?.remove()
    box = null
  }

  on("pointerdown", (event) => {
    const spot = spotOf(event)
    fingers.set(event.pointerId, spot)
    const both = two()
    if (both) {
      const [a, b] = both
      pinch = {
        far: Math.max(20, Math.abs(a[0] - b[0])),
        view: controls.view(),
        share: shareOf((a[0] + b[0]) / 2),
      }
      drop()
      return controls.read(null)
    }
    if (event.button !== 0) return
    hold = { start: spot, view: controls.view(), moved: false }
    controls.read(spot)
  })

  on("pointermove", (event) => {
    const spot = spotOf(event)
    if (fingers.has(event.pointerId)) fingers.set(event.pointerId, spot)
    const both = two()
    const layout = controls.layout()
    if (pinch && both && layout?.canZoom) {
      const far = Math.max(20, Math.abs(both[0][0] - both[1][0]))
      return controls.look(
        zoomedView(layout, pinch.view, far / pinch.far, pinch.share)
      )
    }
    if (!hold || !layout?.canZoom) return controls.read(spot)
    const by = spot[0] - hold.start[0]
    if (!hold.moved && Math.abs(by) < 5) return
    if (!hold.moved) {
      hold.moved = true
      // Only now: a click that is caught does not reach a link or a double click.
      plot.setPointerCapture(event.pointerId)
    }
    const area = layout.frames[0]?.box
    if (!area) return
    if (hold.view) {
      controls.read(null)
      return controls.pan(hold.view, -by / area.width)
    }
    if (event.pointerType === "touch") return controls.read(spot)
    controls.read(null)
    if (!box) {
      box = document.createElement("div")
      box.style.cssText =
        "position:absolute;top:0;bottom:0;background:var(--kc-ring);opacity:.22;pointer-events:none"
      plot.append(box)
    }
    const ends = [hold.start[0], spot[0]].map((x) =>
      Math.min(area.x + area.width, Math.max(area.x, x))
    )
    box.style.left = `${Math.min(...ends)}px`
    box.style.width = `${Math.abs((ends[1] ?? 0) - (ends[0] ?? 0))}px`
  })

  const release = (event: PointerEvent, isDone: boolean) => {
    fingers.delete(event.pointerId)
    if (fingers.size < 2) pinch = null
    const layout = controls.layout()
    if (isDone && hold?.moved && box && layout)
      controls.look(
        chosenView(
          layout,
          hold.view,
          shareOf(hold.start[0]),
          shareOf(spotOf(event)[0])
        )
      )
    drop()
  }
  on("pointerup", (event) => release(event, true))
  on("pointercancel", (event) => {
    release(event, false)
    controls.read(null)
  })
  on("pointerleave", (event) => {
    // A finger leaves as soon as it lifts. What it read stays until the next tap.
    if (event.pointerType !== "touch" && !hold) controls.read(null)
  })
  on("blur", () => controls.read(null))
  on("dblclick", (event) => controls.zoom(2, shareOf(spotOf(event)[0])))
  on(
    "wheel",
    (event) => {
      // Without a key the wheel scrolls the page, as everywhere. A trackpad's pinch comes with one.
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      controls.zoom(
        Math.exp(-event.deltaY * (event.deltaMode === 0 ? 0.008 : 0.15)),
        shareOf(spotOf(event)[0])
      )
    },
    { passive: false }
  )

  on("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const keys: Partial<Record<string, () => void>> = {
      ArrowLeft: () => controls.step(event.shiftKey ? -10 : -1),
      ArrowRight: () => controls.step(event.shiftKey ? 10 : 1),
      ArrowUp: () => controls.step(-1),
      ArrowDown: () => controls.step(1),
      PageUp: () => controls.step(-10),
      PageDown: () => controls.step(10),
      Home: () => controls.step(Number.NEGATIVE_INFINITY),
      End: () => controls.step(Number.POSITIVE_INFINITY),
      "+": () => controls.zoom(2),
      "=": () => controls.zoom(2),
      "-": () => controls.zoom(0.5),
      "0": () => controls.look(null),
      Escape: () => controls.read(null),
    }
    const act = keys[event.key]
    if (!act) return
    event.preventDefault()
    act()
  })
}
