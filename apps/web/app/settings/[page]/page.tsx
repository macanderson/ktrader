import { getProfile, getViewer } from "@ktrader/db"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"

import { requireOwnerPage } from "@/app/owner"
import { SettingsForm, SettingsSkeleton } from "@/components/settings/form"
import { lockedFields } from "@/lib/settings/access"
import { fieldsOf, findPage, SETTINGS_PAGES } from "@/lib/settings/registry"

type Props = PageProps<"/settings/[page]">

export const generateStaticParams = () =>
  SETTINGS_PAGES.map(({ slug }) => ({ page: slug }))

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: findPage((await params).page)?.title }
}

export default function SettingsPage({ params }: Props) {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <Settings params={params} />
    </Suspense>
  )
}

/** Which page it is comes from the registry, and what is locked from the person's plan. */
async function Settings({ params }: Pick<Props, "params">) {
  const page = findPage((await params).page)
  if (!page) notFound()
  await connection()
  await requireOwnerPage()
  const viewer = await getViewer()
  return (
    <SettingsForm
      slug={page.slug}
      locked={lockedFields(viewer, fieldsOf(page))}
      profile={await getProfile(viewer)}
    />
  )
}
