"use client"

import { LiveProvider } from "@/components/live-provider"
import { liveSource } from "@/lib/live"

/**
 * Puts what the worker sees under every page. The pages themselves come from
 * the server as they are: only the parts that read live data are drawn here.
 */
export function LiveFeed({ children }: { children: React.ReactNode }) {
  return <LiveProvider live={liveSource}>{children}</LiveProvider>
}
