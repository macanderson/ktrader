"use client"

/** Any JSON, laid out to be read: rows of names and values, and a table for a list of like items. */
import { Button } from "@ktrader/ui/components/button"
import { ScrollBox } from "@ktrader/ui/kit/scroll-box"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import {
  columnsOf,
  inLine,
  isRow,
  nameOf,
  plain,
  type Row,
  shortened,
} from "@/lib/agent/step-words"

const FEW = 20
/** More at once would make a slow phone wait. */
const MORE = 200
const MOST_COLUMNS = 12
const SHORT = 160
/** Deeper than this a value is one line of JSON. */
const DEEPEST = 3

const More = ({
  onClick,
  isOpen,
  children,
}: {
  onClick: () => void
  isOpen?: boolean
  children: React.ReactNode
}) => (
  <Button
    variant="link"
    size="xs"
    aria-expanded={isOpen}
    className="h-auto px-0 text-foreground underline touch-target"
    onClick={onClick}
  >
    {children}
  </Button>
)

function Text({ text, isNumber }: { text: string; isNumber?: boolean }) {
  const [isOpen, setOpen] = React.useState(false)
  const isLong = text.length > SHORT
  return (
    <span
      className={cn(
        "[overflow-wrap:anywhere] whitespace-pre-wrap",
        isNumber && "figure"
      )}
    >
      {isOpen ? text : shortened(text, SHORT)}
      {isLong && (
        <>
          {" "}
          <More isOpen={isOpen} onClick={() => setOpen(!isOpen)}>
            {isOpen ? "Show less" : "Show all"}
          </More>
        </>
      )}
    </span>
  )
}

/** The first items of a list, and a way to the others. */
function useFirst<T>(all: readonly T[]): [readonly T[], React.ReactNode] {
  const [count, setCount] = React.useState(FEW)
  const left = all.length - count
  return [
    all.slice(0, count),
    left > 0 && (
      <More onClick={() => setCount(count + MORE)}>
        Show {Math.min(left, MORE)} more of {all.length}
      </More>
    ),
  ]
}

function Rows({ row, depth }: { row: Row; depth: number }) {
  const [entries, more] = useFirst(Object.entries(row))
  return (
    <>
      <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1">
        {entries.map(([key, value]) => {
          const isWide =
            (isRow(value) && Object.keys(value).length > 0) ||
            (Array.isArray(value) && value.some(isRow))
          return (
            <div
              key={key}
              className={cn(
                "col-span-2 grid gap-x-3",
                isWide ? "gap-y-1" : "grid-cols-subgrid"
              )}
            >
              <dt className="[overflow-wrap:anywhere] text-muted-foreground">
                {nameOf(key)}
              </dt>
              <dd className={cn("min-w-0", isWide && "border-l pl-3")}>
                <Value name={key} value={value} depth={depth + 1} />
              </dd>
            </div>
          )
        })}
      </dl>
      {more}
    </>
  )
}

function Table({
  name,
  list,
  columns,
}: {
  name: string
  list: readonly Row[]
  columns: readonly string[]
}) {
  const [rows, more] = useFirst(list)
  const shown = columns.slice(0, MOST_COLUMNS)
  const numbers = new Set(
    shown.filter((key) =>
      list.every((row) => row[key] == null || typeof row[key] === "number")
    )
  )
  return (
    <>
      <ScrollBox label={name === "" ? "Table" : nameOf(name)}>
        <table className="w-full">
          <thead>
            <tr>
              {shown.map((key) => (
                <th
                  key={key}
                  scope="col"
                  className={cn(
                    "border-b border-border-strong py-1 pr-3 font-medium whitespace-nowrap text-muted-foreground last:pr-0",
                    numbers.has(key) ? "text-right" : "text-left"
                  )}
                >
                  {nameOf(key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                {shown.map((key) => (
                  <td
                    key={key}
                    className={cn(
                      "max-w-64 min-w-0 border-b py-1 pr-3 align-top last:pr-0",
                      numbers.has(key) && "text-right whitespace-nowrap"
                    )}
                  >
                    <Text
                      text={inLine(key, row[key])}
                      isNumber={typeof row[key] === "number"}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollBox>
      {columns.length > MOST_COLUMNS && (
        <p className="text-muted-foreground">
          {columns.length - MOST_COLUMNS} more columns are in the raw JSON.
        </p>
      )}
      {more}
    </>
  )
}

function List({
  name,
  list,
  depth,
}: {
  name: string
  list: readonly unknown[]
  depth: number
}) {
  const [items, more] = useFirst(list)
  return (
    <>
      <ol className="space-y-1">
        {items.map((one, index) => (
          <li key={index}>
            <Value name={name} value={one} depth={depth + 1} />
          </li>
        ))}
      </ol>
      {more}
    </>
  )
}

export function Value({
  name = "",
  value,
  depth = 0,
}: {
  name?: string
  value: unknown
  depth?: number
}) {
  const text = plain(name, value)
  if (text !== null)
    return <Text text={text} isNumber={typeof value === "number"} />
  if (depth <= DEEPEST && isRow(value) && Object.keys(value).length > 0)
    return <Rows row={value} depth={depth} />
  if (Array.isArray(value)) {
    const columns = columnsOf(value)
    if (columns)
      return <Table name={name} list={value as Row[]} columns={columns} />
    if (depth <= DEEPEST && value.some((one) => plain(name, one) === null))
      return <List name={name} list={value} depth={depth} />
  }
  return (
    <Text
      text={
        isRow(value) && Object.keys(value).length === 0
          ? "None"
          : inLine(name, value)
      }
    />
  )
}
