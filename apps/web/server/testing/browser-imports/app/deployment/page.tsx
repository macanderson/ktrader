"use client"

import { deploymentLock } from "../../../../../lib/owner/deployment"

export default function Page() {
  return <p>{deploymentLock().state}</p>
}
