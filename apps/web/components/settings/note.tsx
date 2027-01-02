import { CheckIcon, TriangleAlertIcon } from "lucide-react"

/** What came of something, or what is in the way, as a sentence with its sign. */
export function Note({
  kind,
  children,
}: {
  kind: "good" | "bad"
  children: React.ReactNode
}) {
  const Icon = kind === "good" ? CheckIcon : TriangleAlertIcon
  return (
    <p
      className={
        kind === "good"
          ? "flex items-start gap-2 text-ui"
          : "flex items-start gap-2 rounded-lg bg-warn-wash p-3 text-ui"
      }
    >
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}
