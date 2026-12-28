import * as React from "react"

const nothingToWatch = () => () => {}

/** False in the prerendered page, true in the browser. For what only the browser knows, such as the chosen theme. */
export const useMounted = (): boolean =>
  React.useSyncExternalStore(
    nothingToWatch,
    () => true,
    () => false
  )
