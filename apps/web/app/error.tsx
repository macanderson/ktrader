"use client"

import { PageError } from "@/components/page-error"
import { StandAlone } from "@/components/shell/stand-alone"

/** For what breaks outside the frames of the app and the settings, which show their own. */
export default function RootError(
  props: React.ComponentProps<typeof PageError>
) {
  return (
    <StandAlone>
      <PageError {...props} />
    </StandAlone>
  )
}
