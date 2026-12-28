/** The name of the page, what it is for, and its main control. */
export function PageHeader({
  title,
  description,
  action,
}: {
  title: string
  description?: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 md:mb-8">
      <div className="min-w-0">
        <h1 className="text-3xl headline md:text-4xl">{title}</h1>
        {description && (
          <p className="mt-2 max-w-[62ch] text-muted-foreground md:text-base">
            {description}
          </p>
        )}
      </div>
      {action}
    </header>
  )
}
