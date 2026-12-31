/**
 * The one host name that serves MCP, `KTRADER_MCP_HOST`. Without that setting every host
 * does, as on Vercel. With it, that host serves nothing else, and no other host serves MCP.
 *
 * Name a host that begins with "mcp.", such as mcp.ktrader.app: `config.matcher` in
 * `proxy.ts` is fixed when the app is built, and lets the proxy see Next's own files on
 * such a host only.
 */

/** Where MCP is answered. */
export const MCP_PATH = "/api/mcp"
/** What a client may ask on the MCP host. */
const WAYS_IN: ReadonlySet<string> = new Set([MCP_PATH, "/", "/mcp"])

/** A host as it is written in a request, without its port and without the dot a full name may end with. */
const nameOf = (host: string): string =>
  host.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "")

/** What the setting makes of a request: nothing special, MCP, or no such address. */
export function mcpDoor(
  host: string | null,
  pathname: string,
  setting: string | undefined
): "pass" | "mcp" | "not_found" {
  const mcpHost = nameOf(setting ?? "")
  if (mcpHost === "") return "pass"
  if (nameOf(host ?? "") === mcpHost)
    return WAYS_IN.has(pathname) ? "mcp" : "not_found"
  return pathname === MCP_PATH ? "not_found" : "pass"
}
