"use client"

import * as React from "react"

/**
 * Starts `public/sw.js`, which shows the offline page and carries notifications
 * on a phone. Not in development, where it would outlive the server it came from.
 */
export function ServiceWorker() {
  React.useEffect(() => {
    if (process.env.NODE_ENV !== "production") return
    // Private windows and some settings refuse it. The app works the same without.
    void navigator.serviceWorker
      ?.register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(() => undefined)
  }, [])
  return null
}
