import type * as React from "react"

import { cn } from "@ktrader/ui/lib/utils"

/** A label and where it sits, in percent of the plot. */
export interface Tick {
  at: number
  label: string
}

const edgeAligned = (at: number) =>
  at < 5 ? "" : at > 95 ? "-translate-x-full" : "-translate-x-1/2"

/**
 * The frame the kit's charts share: hairline grid, figures in a gutter on the
 * right, labels below. Shapes go in `children` (a 100 by 100 drawing that
 * stretches to fit), anything that must not stretch goes in `marks`.
 */
export function Plot({
  rows,
  columns,
  children,
  marks,
  className,
  ...plotProps
}: {
  rows: Tick[]
  columns: Tick[]
  children?: React.ReactNode
  marks?: React.ReactNode
} & Omit<React.ComponentProps<"div">, "children">) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_3.25rem] text-2xs text-muted-foreground">
      <div
        {...plotProps}
        className={cn("relative h-48 touch-pan-y rounded-sm", className)}
      >
        {rows.map((row) => (
          <div
            key={row.at}
            aria-hidden="true"
            className="absolute inset-x-0 h-px bg-border"
            style={{ top: `${row.at}%` }}
          />
        ))}
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="absolute inset-0 size-full overflow-visible"
        >
          {children}
        </svg>
        {marks}
      </div>
      <div aria-hidden="true" className="relative">
        {rows.map((row) => (
          <span
            key={row.at}
            className="absolute left-2 -translate-y-1/2 whitespace-nowrap tabular-nums"
            style={{ top: `${row.at}%` }}
          >
            {row.label}
          </span>
        ))}
      </div>
      <div aria-hidden="true" className="relative mt-1.5 h-4">
        {columns.map((column) => (
          <span
            key={column.at}
            className={cn(
              "absolute whitespace-nowrap tabular-nums",
              edgeAligned(column.at)
            )}
            style={{ left: `${column.at}%` }}
          >
            {column.label}
          </span>
        ))}
      </div>
    </div>
  )
}

/** The vertical hairline through the point being read. */
export function Crosshair({ at }: { at: number }) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 w-px bg-faint"
      style={{ left: `${at}%` }}
    />
  )
}

/** A dot with a ring in the colour of the page, so it stays visible on top of a line. */
export function Dot({
  x,
  y,
  className,
}: {
  x: number
  y: number
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute size-2 -translate-1/2 rounded-full ring-2 ring-background",
        className
      )}
      style={{ left: `${x}%`, top: `${y}%` }}
    />
  )
}

/** The numbers behind a chart, one click away. */
export function ChartTable({
  caption,
  head,
  rows,
}: {
  caption: string
  head: string[]
  rows: string[][]
}) {
  return (
    <details className="mt-3 text-ui">
      <summary className="inline-flex min-h-6 cursor-pointer items-center rounded-md text-muted-foreground underline decoration-border-strong underline-offset-4 touch-target hover:text-foreground">
        Show as a table
      </summary>
      <div
        role="group"
        aria-label={caption}
        tabIndex={0}
        className="relative mt-2 max-h-72 overflow-auto rounded-lg border"
      >
        <table className="w-full figure text-xs">
          <caption className="sr-only">{caption}</caption>
          <thead className="sticky top-0 bg-muted text-left font-sans text-muted-foreground">
            <tr>
              {head.map((name) => (
                <th
                  key={name}
                  scope="col"
                  className="px-3 py-1.5 font-medium tracking-normal"
                >
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((cells, row) => (
              // Two rows can start with the same words, for example two trades in one minute.
              <tr key={row}>
                {cells.map((cell, i) => (
                  <td key={head[i]} className="px-3 py-1.5 whitespace-nowrap">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

/** Names what a mark in a chart means. The mark carries the colour, the text stays readable. */
export function Legend({
  items,
  className,
}: {
  items: { label: string; mark: React.ReactNode }[]
  className?: string
}) {
  return (
    <ul
      className={cn(
        "flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground",
        className
      )}
    >
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="contents">
            {item.mark}
          </span>
          {item.label}
        </li>
      ))}
    </ul>
  )
}
