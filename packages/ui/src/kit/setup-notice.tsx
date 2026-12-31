import { Explain } from "@ktrader/ui/kit/explain"
import { cn } from "@ktrader/ui/lib/utils"

/** One setting that is not there, and what the app would gain from it. */
export interface MissingSetting {
  id: string
  /** What is switched off: "Live prices". */
  title: string
  /** What it would add, as a full sentence. It stands behind an icon. */
  adds: string
  /** The environment variables to set. Names only: a value never reaches the page. */
  variables: string[]
}

const COUNTED = [
  "One thing is",
  "Two things are",
  "Three things are",
  "Four things are",
]

/** Lists what is switched off for lack of a setting. Shows nothing when nothing is missing. */
export function SetupNotice({
  missing,
  className,
}: {
  missing: MissingSetting[]
  className?: string
}) {
  if (missing.length === 0) return null
  return (
    <section
      aria-label="Setup"
      className={cn("self-start rounded-xl border bg-card p-4", className)}
    >
      <div className="flex items-center gap-1">
        <h2 className="text-lg headline">
          {COUNTED[missing.length - 1] ?? `${missing.length} things are`}{" "}
          switched off
        </h2>
        <Explain about="what is switched off">
          {missing.length === 1
            ? "It needs a setting in this deployment. ktrader works without it."
            : "Each needs a setting in this deployment. ktrader works without them."}
        </Explain>
      </div>
      <ul className="mt-3 divide-y">
        {missing.map((setting) => (
          <li key={setting.id} className="flex gap-3 py-3 last:pb-0">
            <span
              aria-hidden="true"
              className="mt-1 size-3 shrink-0 rounded-full border-[1.5px] border-dashed border-faint"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1">
                <h3 className="font-medium">{setting.title}</h3>
                <Explain about={setting.title}>{setting.adds}</Explain>
              </div>
              <p className="mt-1.5 flex flex-wrap gap-1.5">
                {setting.variables.map((name) => (
                  <code
                    key={name}
                    className="rounded-md bg-muted px-1.5 py-0.5 text-2xs break-all text-soft"
                  >
                    {name}
                  </code>
                ))}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
