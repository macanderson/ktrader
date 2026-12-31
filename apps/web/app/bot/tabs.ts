/** The parts of the Bot page. Which one is open stands in the address, so that a reload and a link keep it: a `value` never changes, a `label` may. */
export const TABS = [
  { value: "run", label: "Profit and loss" },
  { value: "live", label: "Now" },
  { value: "history", label: "History" },
  { value: "setup", label: "Settings" },
] as const
export type Tab = (typeof TABS)[number]["value"]

/** The tab with this name. Anything else opens the first one. */
export const tabOf = (name: string | null): Tab =>
  TABS.find(({ value }) => value === name)?.value ?? "run"

/** The address with this tab in it. Everything else stays, `?practice` for example. */
export const tabAddress = (path: string, search: string, tab: Tab): string =>
  addressWith(path, search, "tab", tab === "run" ? null : tab)

/** The address with this run in it. Null for the newest one. */
export const runAddress = (
  path: string,
  search: string,
  run: string | null
): string => addressWith(path, search, "run", run)

/** The address with this parameter in it, or without it for null. */
export function addressWith(
  path: string,
  search: string,
  name: string,
  value: string | null
): string {
  const params = new URLSearchParams(search)
  if (value === null) params.delete(name)
  else params.set(name, value)
  // `practice` has no value, and an address without one stays readable.
  const query = params.toString().replace(/=(?=&|$)/g, "")
  return query === "" ? path : `${path}?${query}`
}
