"use client"

import * as React from "react"
import { ThemeProvider as NextThemesProvider, useTheme } from "next-themes"

import { THEME_COLORS } from "@/lib/theme-colors"

// The script sets the theme before the first paint. React complains when it
// meets a runnable script on the client, where this one has nothing left to do.
const scriptProps = {
  type: typeof window === "undefined" ? "text/javascript" : "text/plain",
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      scriptProps={scriptProps}
    >
      <BrowserBarColor />
      {children}
    </NextThemesProvider>
  )
}

/** Somebody who picks dark on a light phone should not keep a light address bar. */
function BrowserBarColor() {
  const { resolvedTheme } = useTheme()
  React.useEffect(() => {
    if (resolvedTheme !== "light" && resolvedTheme !== "dark") return
    for (const meta of document.querySelectorAll('meta[name="theme-color"]'))
      meta.setAttribute("content", THEME_COLORS[resolvedTheme])
  }, [resolvedTheme])
  return null
}
