import * as React from "react"

/**
 * The latest value that lasted for `ms`. Something that changes back and forth
 * every second stays readable that way.
 */
export function useSteady<T>(value: T, ms: number): T {
  const [steady, setSteady] = React.useState(value)
  React.useEffect(() => {
    const timer = setTimeout(() => setSteady(() => value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return steady
}
