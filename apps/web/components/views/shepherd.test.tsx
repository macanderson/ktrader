import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { sampleShepherd, shepherdNeverAwake } from "@/app/kit/shepherd-samples"

import { ShepherdView } from "./shepherd"

const words = (view: React.ReactElement): string =>
  renderToStaticMarkup(view)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")

it("opens the newest report alone, and says of each wake why it was and how it ended", () => {
  const view = <ShepherdView reading={sampleShepherd} />
  const html = renderToStaticMarkup(view)
  expect(html.match(/<details[^>]*open=""/g)).toHaveLength(1)
  expect(html.indexOf('open=""')).toBe(html.indexOf("<details") + 9)
  const text = words(view)
  expect(text).toContain("Alarm: Ether's edge may have faded 1 change, $0.87")
  expect(text).toContain("Research No changes, $0.62")
  expect(text).toContain("Daily No changes, $0.41")
  expect(text).toContain("Did not end well")
  // Nobody knows why one that cannot be read was.
  expect(text).toContain("Unknown time Cannot be read")
  // A change that failed says so in words.
  expect(text).toMatch(/Start Paper 3\. Not done/)
  expect(html).toContain('href="/shepherd?before=sample-older"')
})

it("says how to switch it on, and names no next wake while it is off", () => {
  const text = words(<ShepherdView reading={shepherdNeverAwake} />)
  expect(text).toContain("State Off")
  expect(text).toContain("Next daily wake – not known yet")
  expect(text).toContain("set SHEPHERD_WAKE_LIMIT_USD")
  expect(text).toContain("No report yet")
})

it("on an older page it leads back and keeps quiet about the last cost", () => {
  const view = (
    <ShepherdView
      reading={{ ...sampleShepherd, wakes: [], older: null }}
      isOlder
    />
  )
  expect(words(view)).toContain("Newest reports")
  expect(words(view)).toContain("No older reports")
  expect(words(view)).not.toContain("Last wake cost")
})
