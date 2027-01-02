/**
 * The words of the agent as HTML. They can hold what somebody else wrote in the news, a paper or
 * a page, so nothing in them is trusted: HTML is shown as the text it is, a link leads only to
 * an address that is safe to open, and no picture is loaded, because its address could carry
 * what was said to whoever wrote it.
 */
import { ScrollBox } from "@ktrader/ui/kit/scroll-box"
import * as React from "react"
import ReactMarkdown, { type Components, type Options } from "react-markdown"
import remarkGfm from "remark-gfm"

import { hideSecrets } from "@/lib/agent/hide-secrets"
import { wholeMarkdown } from "@/lib/agent/whole-markdown"

/** The address of a link, or an empty text when it may not be opened. */
export function safeAddress(address: string): string {
  // A page of ktrader. Two slashes lead to another host.
  if (/^\/(?![/\\])/.test(address)) return address
  const protocol = URL.parse(address)?.protocol ?? ""
  return ["http:", "https:", "mailto:"].includes(protocol) ? address : ""
}

interface Node {
  type: string
  value?: string
  children?: Node[]
}
/** One new line is a new line, as the agent's answers have always been shown. */
function breakLines(node: Node): void {
  node.children = node.children?.flatMap((child): Node[] => {
    breakLines(child)
    if (child.type !== "text" || !child.value?.includes("\n")) return [child]
    return child.value
      .split("\n")
      .flatMap((value, index): Node[] => [
        ...(index > 0 ? [{ type: "break" }] : []),
        { type: "text", value },
      ])
  })
}

const Link = ({
  href,
  children,
}: {
  href?: string
  children?: React.ReactNode
}) =>
  href ? (
    <a
      href={href}
      title={href}
      className="font-medium break-words underline underline-offset-3"
      {...(!href.startsWith("/") && {
        target: "_blank",
        rel: "noopener noreferrer nofollow",
      })}
    >
      {children}
    </a>
  ) : (
    <>{children}</>
  )

const Heading = ({ children }: { children?: React.ReactNode }) => (
  <h3 className="mt-1 font-semibold">{children}</h3>
)

const COMPONENTS: Components = {
  a: ({ href, children }) => <Link href={href}>{children}</Link>,
  img: ({ src, alt }) => (
    <Link href={typeof src === "string" ? src : undefined}>
      {alt || "Picture"}
    </Link>
  ),
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h5: Heading,
  h6: Heading,
  ul: ({ children }) => (
    <ul className="list-disc space-y-1 pl-5">{children}</ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className="list-decimal space-y-1 pl-5 tabular-nums">
      {children}
    </ol>
  ),
  // The box of a list of tasks. It only shows something, so it is no control.
  input: ({ checked }) => (
    <span role="img" aria-label={checked ? "Done" : "Not done"}>
      {checked ? "☑" : "☐"}
    </span>
  ),
  blockquote: ({ children }) => (
    <blockquote className="space-y-2 border-l-2 border-border-strong pl-3 text-soft">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-1" />,
  code: ({ children }) => (
    <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.9em]">
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <ScrollBox
      label="Code"
      className="rounded-lg bg-muted px-3 py-2 text-xs leading-5 [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-xs"
    >
      <pre>{children}</pre>
    </ScrollBox>
  ),
  table: ({ children }) => (
    <ScrollBox label="Table">
      <table className="w-full text-ui tabular-nums">{children}</table>
    </ScrollBox>
  ),
  th: ({ children, style }) => (
    <th
      style={style}
      className="border-b border-border-strong py-1 pr-4 text-left font-medium text-muted-foreground last:pr-0"
    >
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="border-b py-1 pr-4 align-top last:pr-0">
      {children}
    </td>
  ),
}

const PLUGINS: Options["remarkPlugins"] = [remarkGfm, () => breakLines]

export const Markdown = React.memo(function Markdown({
  text,
  isRunning = false,
}: {
  text: string
  /** More of it still comes in, so its end can be half a mark. */
  isRunning?: boolean
}) {
  // Two answers can each have a first footnote.
  const id = React.useId()
  return (
    <div className="flex min-w-0 flex-col gap-2 leading-relaxed break-words [&_li>p]:inline">
      <ReactMarkdown
        remarkPlugins={PLUGINS}
        remarkRehypeOptions={{ clobberPrefix: id }}
        components={COMPONENTS}
        urlTransform={safeAddress}
      >
        {wholeMarkdown(hideSecrets(text), isRunning)}
      </ReactMarkdown>
    </div>
  )
})
