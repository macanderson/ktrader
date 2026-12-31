"use client"

import type { Profile } from "@ktrader/db"
import { Button } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { useMounted } from "@ktrader/ui/hooks/use-mounted"
import { Panel } from "@ktrader/ui/kit/panel"
import { CheckIcon, TriangleAlertIcon } from "lucide-react"

import { PageHeader } from "@/components/page-header"
import { SettingsFieldView } from "@/components/settings/fields"
import { retrySettings, useAccountState } from "@/lib/live"
import type { AccountState } from "@/lib/live"
import { fieldsOf, findPage } from "@/lib/settings/registry"
import type { SettingsField, SettingsPage } from "@/lib/settings/registry"

/** One page of settings, drawn from its entry in the registry. */
export function SettingsForm({
  slug,
  locked,
  profile,
}: {
  slug: string
  /** Names of the fields that the person's plan does not include. */
  locked: readonly string[]
  profile: Profile
}) {
  // Saved choices are only known in the browser. Until then no value is shown, rather than a wrong one.
  const isMounted = useMounted()
  // Icons and the rest of an entry do not travel from the server, so it is looked up here again.
  const page = findPage(slug)
  if (!page) return null
  const isMixed = isKeptInTwoPlaces(page)
  return (
    <>
      <PageHeader title={page.title} explain={page.description} />
      {isMounted ? (
        <div className="grid gap-10">
          {page.sections.map(({ title, fields }) => (
            <Panel key={title} title={title}>
              <div className="grid gap-6">
                {fields.map((field) => (
                  <SettingsFieldView
                    key={field.key}
                    field={field}
                    isLocked={locked.includes(field.key)}
                    profile={profile}
                  />
                ))}
                {isMixed && <Whereabouts fields={fields} />}
              </div>
            </Panel>
          ))}
          {!isMixed && <Whereabouts fields={fieldsOf(page)} />}
        </div>
      ) : (
        <FieldsSkeleton />
      )}
    </>
  )
}

export function SettingsSkeleton() {
  return (
    <>
      <Skeleton className="mb-2 h-8 w-44" />
      <Skeleton className="mb-8 h-5 w-64 max-w-full" />
      <FieldsSkeleton />
    </>
  )
}

function FieldsSkeleton() {
  return (
    <div role="status" className="grid gap-6">
      <span className="sr-only">Loading settings</span>
      <Skeleton className="h-16" />
      <Skeleton className="h-16" />
    </div>
  )
}

const scopesOf = (fields: readonly SettingsField[]) =>
  new Set(fields.map((field) => ("scope" in field ? field.scope : null)))

/** Whether some choices of a page follow the person and others stay in the browser. Each group says it for itself then. */
function isKeptInTwoPlaces(page: SettingsPage<SettingsField>): boolean {
  const scopes = scopesOf(fieldsOf(page))
  return scopes.has("account") && scopes.has("device")
}

/** Where these choices are kept, and whether they have got there. */
function Whereabouts({ fields }: { fields: readonly SettingsField[] }) {
  const scopes = scopesOf(fields)
  if (scopes.has("account")) return <AccountStatus />
  if (!scopes.has("device")) return null
  return (
    <p className="border-t pt-4 text-xs text-muted-foreground">
      These settings stay in this browser. Set them again on each device you
      use.
    </p>
  )
}

function AccountStatus() {
  const state = useAccountState()
  if (state.kind === "failed")
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warn-wash p-3 text-ui"
      >
        <p className="flex min-w-0 flex-1 basis-60 items-start gap-2">
          <TriangleAlertIcon
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0"
          />
          <span>
            <strong className="font-semibold">
              {state.isWaiting
                ? "Your change is not saved to your account yet."
                : "Your account settings could not be updated."}
            </strong>{" "}
            {state.problem}
            {state.isWaiting && " Until then it counts in this browser only."}
          </span>
        </p>
        <Button
          variant="outline"
          className="touch-target"
          onClick={() => void retrySettings()}
        >
          Try again
        </Button>
      </div>
    )
  return (
    <p
      role="status"
      className="flex items-center gap-1.5 border-t pt-4 text-xs text-muted-foreground"
    >
      {state.kind === "saved" && (
        <CheckIcon aria-hidden="true" className="size-3.5" />
      )}
      {wordsFor(state)}
    </p>
  )
}

function wordsFor(state: Exclude<AccountState, { kind: "failed" }>): string {
  switch (state.kind) {
    case "asking":
      return "Checking your account."
    case "saving":
      return "Saving to your account."
    case "saved":
      return "Saved to your account. These settings follow you to every browser."
    case "browser_only":
      return state.why === "practice"
        ? "Practice mode does not use your account. Changes count in this browser now, and are saved to your account the next time you open ktrader without practice mode."
        : "No database is connected, so these settings stay in this browser."
  }
}
