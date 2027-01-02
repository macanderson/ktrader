import { cn } from "@ktrader/ui/lib/utils"

export interface Column<Row> {
  head: string
  cell: (row: Row) => React.ReactNode
  /** Figures line up on the right. */
  numeric?: boolean
  /** Left out when there is little room. */
  wideOnly?: boolean
  /** A width class, for tables that should line up with each other. */
  width?: string
  /** A link or a button at the end of the row. Its heading is for screen readers only. */
  action?: boolean
}

/**
 * A plain table of records. The first column names the row. Scrolls by itself when it is too wide:
 * on a phone its headings break and its columns move closer first, so that the last column stays in view. */
export function DataTable<Row>({
  caption,
  columns,
  rows,
  keyOf,
  className,
}: {
  caption: string
  /** Giving any of them a width fixes the layout. */
  columns: Column<Row>[]
  rows: readonly Row[]
  keyOf: (row: Row) => string
  className?: string
}) {
  const place = ({ numeric, wideOnly, action, width }: Column<Row>) =>
    cn(
      "not-first:pl-2 @min-[23rem]/table:not-first:pl-3 @min-[34rem]/table:not-first:pl-5",
      numeric || action ? "text-right" : "text-left",
      wideOnly && "hidden @min-[34rem]/table:table-cell",
      action && "w-11 not-first:pl-0! pointer-fine:w-8",
      width
    )
  return (
    <div className={cn("@container/table", className)}>
      <div
        role="group"
        aria-label={caption}
        tabIndex={0}
        className="relative overflow-x-auto"
      >
        <table
          className={cn(
            "w-full text-ui",
            columns.some(({ width }) => width) && "table-fixed"
          )}
        >
          <caption className="sr-only">{caption}</caption>
          <thead className="text-muted-foreground">
            <tr className="border-b border-border-strong [&>th]:pb-2 [&>th]:align-bottom [&>th]:eyebrow @min-[34rem]/table:[&>th]:whitespace-nowrap">
              {columns.map((column) => (
                <th key={column.head} scope="col" className={place(column)}>
                  {column.action ? (
                    <span className="sr-only">{column.head}</span>
                  ) : (
                    column.head
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => (
              <tr key={keyOf(row)} className="[&>*]:py-2.5 [&>*]:align-middle">
                {columns.map((column, i) => {
                  const style = cn(
                    place(column),
                    column.numeric && "figure whitespace-nowrap"
                  )
                  return i === 0 ? (
                    <th
                      key={column.head}
                      scope="row"
                      className={cn(style, "font-medium")}
                    >
                      {column.cell(row)}
                    </th>
                  ) : (
                    <td key={column.head} className={cn(style, "text-soft")}>
                      {column.cell(row)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
