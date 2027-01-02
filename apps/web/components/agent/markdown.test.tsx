import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { Markdown, safeAddress } from "./markdown"

const html = (text: string, isRunning = false): string =>
  renderToStaticMarkup(<Markdown text={text} isRunning={isRunning} />)
/** What a person reads. */
const read = (text: string, isRunning = false): string =>
  html(text, isRunning).replace(/<[^>]+>/g, "")

it("turns markdown into HTML", () => {
  const markup = html(
    [
      "It is **up** by `2%`, see [the page](https://example.com/a).",
      "",
      "- one",
      "- two",
      "",
      "1. first",
      "",
      "```js",
      "let a = 1 * 2",
      "```",
      "",
      "| Bot | Result |",
      "| --- | ---: |",
      "| Paper | $2 |",
    ].join("\n")
  )
  for (const tag of ["p", "strong", "code", "a", "ul", "ol", "li", "pre"])
    expect(markup).toMatch(new RegExp(`<${tag}[ >]`))
  for (const tag of ["table", "th", "td"])
    expect(markup).toMatch(new RegExp(`<${tag}[ >]`))
  expect(markup).toContain('rel="noopener noreferrer nofollow"')
  expect(markup.replace(/<[^>]+>/g, "")).not.toMatch(/\*\*|`|\[|\]|---/)
})

it("keeps the lines of an answer apart, as before there was markdown", () => {
  expect(html("One\nTwo")).toMatch(/One<br\/>\s*Two/)
})

it("shows HTML as text and never runs it", () => {
  const markup = html(
    'Hi <script>alert(1)</script> <img src=x onerror="alert(1)">\n\n<iframe src="https://example.com"></iframe>'
  )
  expect(markup).not.toMatch(/<(script|img|iframe)/)
  expect(markup).toContain("&lt;script&gt;")
})

it("links only to addresses that are safe, and loads no picture", () => {
  for (const address of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "data:text/html,x",
    "vbscript:x",
    "file:///etc/passwd",
    "//example.com",
    "/\\example.com",
  ])
    expect(safeAddress(address)).toBe("")
  for (const address of ["https://a.example/b", "mailto:a@b.example", "/lab"])
    expect(safeAddress(address)).toBe(address)
  expect(html("[press](javascript:alert(1))")).not.toMatch(/<a |javascript/)
  const picture = html("![a chart](https://example.com/x.png?said=secret)")
  expect(picture).not.toContain("<img")
  expect(picture).toContain("a chart</a>")
})

it("shows no half mark at any moment while an answer comes in", () => {
  const answer = [
    "The **paper bot** made *two* trades with `above-98`, see [the lab](https://example.com/lab_a).",
    "",
    "- **Won**: 1",
    "- **Lost**: 1",
    "",
    "| Bot | Result |",
    "| --- | --- |",
    "| Paper | **$2** |",
    "",
    "```js",
    "let a",
    "```",
    "",
    "~~old~~ __new__ ***both***",
    "",
    "Done.",
  ].join("\n")
  for (let end = 1; end <= answer.length; end++)
    expect(read(answer.slice(0, end), true)).not.toMatch(/[*`[\]|~_]|https:|--/)
  expect(read(answer, true)).toContain("Done.")
})

it("leaves the code alone that is still coming in", () => {
  expect(read("```\na | b ** c", true)).toContain("a | b ** c")
})

it("hides what looks like a key", () => {
  expect(read(`Use sk-ant-${"a1".repeat(12)} now`)).toBe("Use [hidden] now")
})
