/** The parts of the Bot page. Which one is open stands in the address, so that a reload and a link keep it: a `value` never changes, a `label` may. */
export const TABS = [
  { value: "live", label: "Now" },
  { value: "history", label: "History" },
  { value: "setup", label: "Settings" },
] as const
export type Tab = (typeof TABS)[number]["value"]

/** The tab with this name. Anything else opens the first one. */
export const tabOf = (name: string | null): Tab =>
  TABS.find(({ value }) => value === name)?.value ?? "live"

/** The address with this tab in it. Everything else stays, `?practice` for example. */
export function tabAddress(path: string, search: string, tab: Tab): string {
  const params = new URLSearchParams(search)
  if (tab === "live") params.delete("tab")
  else params.set("tab", tab)
  // `practice` has no value, and an address without one stays readable.
  const query = params.toString().replace(/=(?=&|$)/g, "")
  return query === "" ? path : `${path}?${query}`
}
