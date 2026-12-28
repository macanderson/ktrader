import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata, Route } from "next"
import { redirect } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"

import { BrandMark } from "@/components/shell/brand"
import { nextPath } from "@/lib/owner/gate"
import { deploymentLock } from "@/lib/owner/deployment"
import { howToUnlock } from "@/lib/owner/lock"

import { ownerRefusal } from "../owner"
import { SignInForm } from "./form"

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false, follow: false },
}

export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <>
      <p className="mb-8 flex items-center gap-2 text-base font-semibold tracking-tight">
        <BrandMark />
        ktrader
      </p>
      <Suspense
        fallback={
          <div role="status" aria-label="Loading the sign-in page">
            <Skeleton className="h-64 rounded-2xl" />
          </div>
        }
      >
        <SignIn searchParams={searchParams} />
      </Suspense>
    </>
  )
}

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value

/** Looked up when the page is asked for: whether there is a lock, and whether this visitor already has its key. */
async function SignIn({
  searchParams,
}: Pick<PageProps<"/sign-in">, "searchParams">) {
  await connection()
  const next = nextPath(first((await searchParams).next))
  // Nothing to sign in to, or signed in already: on to the page that was asked for.
  if ((await ownerRefusal()) === null) redirect(next as Route)
  const lock = deploymentLock()
  if (lock.state === "no_key")
    return (
      <>
        <h1 className="sr-only">ktrader is locked</h1>
        <EmptyState
          size="page"
          icon={<LockIcon />}
          title="ktrader is locked"
          description={`Nobody can sign in yet, because this ${lock.onVercel ? "deployment" : "server"} has no access key. ${howToUnlock(lock.onVercel)}`}
        />
      </>
    )
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
      <p className="mt-1 mb-6 text-muted-foreground">
        ktrader shows its owner&apos;s markets and gives commands to their bot,
        so it only opens for the owner.
      </p>
      <SignInForm next={next} />
    </>
  )
}
