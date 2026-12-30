import { Explain } from "@ktrader/ui/kit/explain"

/** The name of the page and its main control. What the page is for stands behind an icon. */
export function PageHeader({
  title,
  explain,
  details,
  action,
}: {
  title: string
  explain?: React.ReactNode
  /** The same for more than about three sentences. It opens in a window. */
  details?: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <header className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 md:mb-8">
      <div className="flex min-w-0 items-center gap-1.5">
        <h1 className="text-3xl headline md:text-4xl">{title}</h1>
        {explain && <Explain about={title}>{explain}</Explain>}
        {details && (
          <Explain about={title} isLong>
            {details}
          </Explain>
        )}
      </div>
      {action}
    </header>
  )
}
