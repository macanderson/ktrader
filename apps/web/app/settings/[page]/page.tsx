import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"

import { NoAnswer } from "@/components/no-answer"
import { SettingsForm, SettingsSkeleton } from "@/components/settings/form"
import { findPage, SETTINGS_PAGES } from "@/lib/settings/registry"
import { pageReading } from "@/server/pages/ask"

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
  const read = await pageReading("settings", page.slug)
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value) notFound()
  return <SettingsForm slug={page.slug} {...read.value} />
}
