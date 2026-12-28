"use client"

import * as React from "react"

import { refreshSettings } from "@/lib/live"

/**
 * Brings the settings from the account when the app opens, so that sizes are
 * right in a browser that has never seen them. Draws nothing.
 */
export function AccountSync() {
  React.useEffect(() => void refreshSettings(), [])
  return null
}
