import { expect, test as plain } from "@playwright/test"

import {
  accessibilityProblems,
  bitcoin,
  expectLive,
  LEVELS,
  openPractice,
  openPracticeAt,
  PAGES,
  SCHEMES,
  seen,
  statusBar,
  test,
  UP_DOWN,
  wordsOf,
} from "./support"

/** Where the pictures of every page go. Playwright empties the folder before a run. */
const SCREENS = "test-results/screens"

/** What each page must show once it is live. */
const CONTENT = {
  // Near the end of a contract the odds can read >99.9% or <0.1%.
  "Up or down": /Odds (up|down)\s*[<>]?[\d.]+%/,
  Levels: /Bitcoin above a level at/,
  Ranges: /Bitcoin between two prices at/,
  Flow: /Orders a second/,
} as const

/**
 * Runs in the page. Adds up how far things moved by themselves, as the browser
 * measures it for "cumulative layout shift", and says what moved.
 *
 * News is left out: a new call changes the card, and the page announces it. A
 * list under the heading `comesAndGoes` is news from top to bottom. A new line on
 * top of the list under `newestFirst` moves the older ones down. That is news too,
 * but what moves outside that list at the same moment counts.
 */
function stability({
  comesAndGoes,
  newestFirst,
  time,
}: {
  comesAndGoes: string
  newestFirst: string
  time: number
}): Promise<{ total: number; moved: string[] }> {
  interface Shift extends PerformanceEntry {
    value: number
    sources: {
      node: Node | null
      previousRect: DOMRectReadOnly
      currentRect: DOMRectReadOnly
    }[]
  }
  const ANNOUNCED_MS = 500
  const size = ({ width, height }: DOMRectReadOnly) => width * height
  const place = ({ x, y, width, height }: DOMRectReadOnly) =>
    [x, y, width, height].map(Math.round).join(" ")

  const under = (heading: string) =>
    [...document.querySelectorAll("section")].filter(
      (section) => section.querySelector("h2")?.textContent === heading
    )
  const lists = under(comesAndGoes)
  const news = [...lists, ...under(newestFirst)]
  const announced: number[] = []
  const announcements = new MutationObserver(() => {
    announced.push(performance.now())
  })
  for (const region of document.querySelectorAll("main [aria-live]"))
    announcements.observe(region, {
      characterData: true,
      childList: true,
      subtree: true,
    })

  /** What these alone add, the way the browser counts it: the room they took and take, times how far they went. */
  const valueOf = (sources: Shift["sources"]): number => {
    const [width, height] = [window.innerWidth, window.innerHeight]
    let room = 0
    let furthest = 0
    for (const { previousRect: from, currentRect: to } of sources) {
      const across =
        Math.min(from.right, to.right) - Math.max(from.left, to.left)
      const down = Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top)
      const both = Math.max(0, across) * Math.max(0, down)
      room += size(from) + size(to) - both
      furthest = Math.max(
        furthest,
        Math.abs(to.x - from.x),
        Math.abs(to.y - from.y)
      )
    }
    return (
      (Math.min(1, room / (width * height)) * furthest) /
      Math.max(width, height)
    )
  }

  return new Promise((resolve) => {
    let total = 0
    const moved: string[] = []
    new PerformanceObserver((list) => {
      for (const {
        value: whole,
        sources,
        startTime,
      } of list.getEntries() as Shift[]) {
        const largestFirst = sources.toSorted(
          (a, b) =>
            size(b.previousRect) +
            size(b.currentRect) -
            size(a.previousRect) -
            size(a.currentRect)
        )
        const isNews =
          lists.some((section) =>
            section.contains(largestFirst[0]?.node ?? null)
          ) || announced.some((at) => Math.abs(at - startTime) < ANNOUNCED_MS)
        if (isNews) continue
        // One number stands for everything that moved in a frame, as if all of it had gone as
        // far as what went furthest. A row that makes room for the price then counts with the
        // way of the signals that came with it. So the rest counts by its own way.
        const others = largestFirst.filter(
          ({ node }) => !news.some((section) => section.contains(node))
        )
        const value =
          others.length < sources.length
            ? Math.min(whole, valueOf(others))
            : whole
        total += value
        // What moved the most is what the number is about.
        const [most] = others
        if (most && value > 0.001)
          moved.push(
            `${value.toFixed(3)} "${most.node?.textContent?.slice(0, 80) ?? ""}" from ${place(most.previousRect)} to ${place(most.currentRect)}`
          )
      }
    }).observe({ type: "layout-shift" })
    setTimeout(() => resolve({ total, moved }), time)
  })
}

/**
 * Runs in the page. How far the chart and what follows it stand below the call,
 * in every frame for `time` milliseconds. The call itself may grow with its news.
 */
function placesBelowCall(time: number): Promise<string[]> {
  const main = document.querySelector("main")
  const call = main?.querySelector("article")
  const below = [
    main?.querySelector("figure"),
    [...(main?.querySelectorAll("a") ?? [])].find((link) =>
      link.textContent?.startsWith("Next")
    ),
  ]
  const seen = new Set<string>()
  const end = performance.now() + time
  return new Promise((resolve) => {
    const look = () => {
      const from = call?.getBoundingClientRect().bottom ?? NaN
      seen.add(
        below
          .map((each) =>
            Math.round((each?.getBoundingClientRect().top ?? NaN) - from)
          )
          .join(" and ")
      )
      if (performance.now() < end) requestAnimationFrame(look)
      else resolve([...seen])
    }
    look()
  })
}

/**
 * The made-up market follows from the time, and so does what moves. A test that measures it opens
 * the pages at a moment of its own, so that it ends the same at any time of day. In the eight
 * seconds from this one the price passes a level four times, once in the frame that brings five
 * signals, and a call starts and ends.
 */
const BUSY = Date.UTC(2026, 11, 30, 11, 19, 50)

for (const { name, path, loading } of PAGES) {
  test.describe(name, () => {
    test("arrives with its layout in place, then shows live numbers that change", async ({
      page,
      request,
    }) => {
      // What the server sends is the page with placeholders, before any script has run.
      const html = await (await request.get(path)).text()
      expect(html).toContain(`aria-label="${loading}"`)
      expect(html).toContain("Skip to the page")

      await openPractice(page, path)
      const main = seen(page.getByRole("main"))
      await expect(main).toContainText(CONTENT[name])

      const price = await bitcoin(page).innerText()
      await expect(bitcoin(page)).not.toHaveText(price)
      const words = await wordsOf(page)
      await expect.poll(() => wordsOf(page)).not.toBe(words)
    })

    for (const scheme of SCHEMES)
      test(`passes the accessibility checks in ${scheme}`, async ({ page }, {
        project,
      }) => {
        await page.emulateMedia({ colorScheme: scheme })
        await openPractice(page, path)
        await expect(page.locator("html")).toHaveClass(new RegExp(scheme))
        expect(await accessibilityProblems(page)).toEqual([])
        // For looking at: test-results/screens/phone/levels-dark.png and so on.
        await page.screenshot({
          path: `${SCREENS}/${project.name}/${name.toLowerCase().replaceAll(" ", "-")}-${scheme}.png`,
          fullPage: true,
        })
      })

    test("does not jump while the numbers change", async ({ page }) => {
      await openPracticeAt(page, path, BUSY)
      const { total, moved } = await page.evaluate(stability, {
        // Sets of contradicting prices come and go by the second.
        comesAndGoes: "Contradicting prices",
        newestFirst: "Signals",
        time: 8_000,
      })
      // Google calls a page stable below 0.1. Numbers that keep their width stay far under it.
      expect(total, moved.join("\n")).toBeLessThan(0.01)
    })
  })
}

// The test above sees a column that is too narrow only when the prices happen to need the room.
test("the pick table has room for the longest text of each column", async ({
  page,
}) => {
  await openPractice(page, LEVELS)
  await expect(page.locator("[data-reserved]").first()).toBeVisible()
  const tooNarrow = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-reserved]")].flatMap(
      (cell) => {
        const longest = cell.dataset.reserved ?? ""
        const copy = cell.cloneNode() as HTMLElement
        // In a call the text is bold, and after a side come the dot and the longest odds.
        const isSide =
          longest === "UP" || longest === "DOWN" || longest === "YES"
        copy.classList.add(isSide ? "font-medium" : "font-semibold")
        if (isSide) {
          const dot = cell.firstElementChild?.cloneNode() ?? ""
          const side = document.createElement("span")
          side.textContent = longest
          copy.append(dot, side, ">99.9%*")
        } else copy.textContent = longest
        cell.after(copy)
        const reserved = parseFloat(getComputedStyle(copy).minWidth)
        copy.style.minWidth = "0"
        const needed = copy.getBoundingClientRect().width
        copy.remove()
        return needed > reserved
          ? [`${longest}: needs ${needed}px, has ${reserved}px`]
          : []
      }
    )
  )
  expect(tooNarrow).toEqual([])
})

/** A list with one signal, what stands below it, and a row beside it with a gap above. */
const SIGNALS_AND_A_ROW = `
  <meta name="viewport" content="width=device-width" />
  <style>
    main { display: grid; grid-template-columns: 180px 180px; align-items: start }
    h2, ul, p { margin: 0; padding: 0; font: 16px/20px sans-serif }
    li { height: 50px }
  </style>
  <main>
    <div>
      <section><h2>Signals</h2><ul><li>Older signal</li></ul></section>
      <p style="height: 300px">Below the list</p>
    </div>
    <div><div id="gap"></div><p style="height: 37px">A row</p></div>
  </main>`

test("a new signal is no jump, but what it moves or what moves beside it is", async ({
  page,
}) => {
  const jumpOf = async (change: {
    /** How high the list is before a signal comes. It holds six. */
    room: number
    signals: number
    gap: number
  }): Promise<number> => {
    await page.setContent(SIGNALS_AND_A_ROW)
    await page.locator("ul").evaluate((list, { room }) => {
      list.style.minHeight = `${room}px`
      // The browser measures from one drawn frame to the next.
      return new Promise((drawn) =>
        requestAnimationFrame(() => requestAnimationFrame(drawn))
      )
    }, change)
    const [{ total }] = await Promise.all([
      page.evaluate(stability, {
        comesAndGoes: "Contradicting prices",
        newestFirst: "Signals",
        time: 500,
      }),
      page.evaluate(({ signals, gap }) => {
        const list = document.querySelector("ul")
        for (let i = 0; i < signals; i++) {
          const line = document.createElement("li")
          line.textContent = "New signal"
          list?.prepend(line)
        }
        const above = document.getElementById("gap")
        if (above) above.style.height = `${gap}px`
      }, change),
    ])
    return total
  }

  expect(await jumpOf({ room: 300, signals: 5, gap: 0 })).toBe(0)
  const row = await jumpOf({ room: 300, signals: 0, gap: 32 })
  expect(row).toBeGreaterThan(0)
  expect(await jumpOf({ room: 300, signals: 5, gap: 32 })).toBeCloseTo(row, 5)
  // Without room for it, a signal moves what stands below the list.
  expect(await jumpOf({ room: 50, signals: 5, gap: 0 })).toBeGreaterThan(0.01)
})

/** Seconds later the made-up price passes a level while a set of contradicting prices arrives. */
const PASSES_A_LEVEL = Date.UTC(2026, 11, 30, 3, 59, 20)

test("nothing jumps when Bitcoin passes a level while contradicting prices come", async ({
  page,
}) => {
  await openPracticeAt(page, LEVELS, PASSES_A_LEVEL)
  const { total, moved } = await page.evaluate(stability, {
    comesAndGoes: "Contradicting prices",
    newestFirst: "Signals",
    time: 12_000,
  })
  expect(total, moved.join("\n")).toBeLessThan(0.01)
})

/** The last minute of the window from 10:00 to 10:15 in New York, on a Monday. */
const LAST_MINUTE = Date.UTC(2026, 11, 28, 15, 14)

test("nothing jumps when the last minute of a window starts", async ({
  page,
  isMobile,
}, { project }) => {
  // The narrowest phone in wide use, where the texts take the most lines.
  if (isMobile) await page.setViewportSize({ width: 375, height: 812 })
  await openPracticeAt(page, UP_DOWN, LAST_MINUTE - 15_000)
  const main = seen(page.getByRole("main"))
  const strip = main.getByRole("region", { name: "Final minute" })
  await expect(main.locator("figure canvas").first()).toBeVisible()
  await expect(strip).toContainText("Starts in")
  const picture = (when: string) =>
    page.screenshot({
      path: `${SCREENS}/${project.name}/last-minute-${when}.png`,
      fullPage: true,
    })
  await picture("before")

  const left = LAST_MINUTE - (await page.evaluate(() => Date.now()))
  expect(left, "milliseconds before the last minute").toBeGreaterThan(1_000)
  const time = left + 5_000
  const [places, { total, moved }] = await Promise.all([
    page.evaluate(placesBelowCall, time),
    page.evaluate(stability, {
      comesAndGoes: "Contradicting prices",
      newestFirst: "Signals",
      time,
    }),
  ])
  await picture("during")
  await expect(strip).toContainText(/\d of 60 readings in/)
  expect(places).toHaveLength(1)
  expect(places[0]).toMatch(/^\d+ and \d+$/)
  expect(total, moved.join("\n")).toBeLessThan(0.01)
})

test("moving between pages keeps the made-up market", async ({
  page,
  isMobile,
}) => {
  const asked: string[] = []
  page.on("request", (request) => asked.push(new URL(request.url()).pathname))
  await openPractice(page, UP_DOWN)

  for (const { name, path } of [
    { name: "Flow", path: "/flow" },
    { name: "Home", path: "/" },
    { name: "Markets", path: "/markets" },
  ]) {
    const links = seen(page.getByRole("navigation", { name: "Pages" }))
    const more = links.getByRole("button", { name: "More" })
    const menu = seen(page.getByRole("dialog", { name: "More" }))
    // A phone has room for four tabs. Flow is behind "More".
    const behindMore = isMobile && name === "Flow"
    if (behindMore) await more.click()
    await seen(page.getByRole("link", { name, exact: true }))
      .first()
      .click()
    await expect(page).toHaveURL(path)
    if (behindMore) {
      // Following a link closes the menu. Its mark is seen by opening the menu again.
      await expect(menu).toHaveCount(0)
      await more.click()
    }
    await expect(
      seen(page.getByRole("link", { name, exact: true })).first()
    ).toHaveAttribute("aria-current", "page")
    if (behindMore) {
      await page.keyboard.press("Escape")
      await expect(menu).toHaveCount(0)
    }
    await expectLive(page)
  }
  // From the list of all contract types back to the one that it began with.
  await seen(page.getByRole("main"))
    .getByRole("link", { name: /^Bitcoin.*15-minute up or down/ })
    .click()
  await expect(page).toHaveURL(UP_DOWN)
  await expectLive(page)
  const price = await bitcoin(page).innerText()
  await expect(bitcoin(page)).not.toHaveText(price)
  // Real prices would have been asked for from the server. What the bots did is no price.
  expect(
    asked.filter(
      (pathname) =>
        pathname.startsWith("/api/") && !pathname.startsWith("/api/trading")
    )
  ).toEqual([])
})

test("says so where the browser cannot run live prices", async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "Worker")
  })
  await page.goto(LEVELS)
  await expect(statusBar(page).getByText("Not connected")).toBeVisible()
  await expect(statusBar(page).getByRole("alert")).toHaveText(
    "Live prices cannot run in this browser. Open ktrader in a newer browser."
  )
  await expect(seen(page.getByRole("main"))).toContainText(
    "Live prices cannot run in this browser"
  )
  expect(await accessibilityProblems(page)).toEqual([])
})

// The plain test: a browser without scripts refuses every script file, and that is no fault of the page.
plain.describe("without JavaScript", () => {
  plain.use({ javaScriptEnabled: false })

  plain("says what is missing and what to do", async ({ page }) => {
    await page.goto("/flow")
    const note = page.locator("noscript p")
    await expect(note).toBeVisible()
    await expect(note).toHaveText(
      "Live prices need JavaScript. Turn it on in your browser, then load the page again."
    )
    await expect(page.getByRole("heading", { name: "Flow" })).toBeVisible()
  })
})

test("the gallery shows its own samples under a clock that stands still", async ({
  page,
}) => {
  await openPractice(page, "/kit/up-down")
  // The sample has a status bar of its own, below the one of the made-up market.
  const sample = seen(page.getByRole("main"))
  const bar = sample.locator("header").first()
  await expect(bar).toContainText("$50,113.42")
  await expect(bar.getByRole("timer")).toHaveText(/^\d\d:\d\d/)
  await expect(sample).toContainText(/Odds (up|down)\s*[\d.]+%/)
  // The chart's code loads after the page, and its table adds tabs and line breaks to the words.
  await expect(sample.locator("figure canvas").first()).toBeVisible()

  // The made-up market around it is live, which `openPractice` waits for, and goes on.
  const words = await sample.innerText()
  await page.waitForTimeout(3_000)
  expect(await sample.innerText()).toBe(words)
})

test("no sentence under a table of picks moves another one when it comes or goes", async ({
  page,
}) => {
  await openPractice(page, LEVELS)
  const main = seen(page.getByRole("main"))
  await expect(main.locator("[data-reserved]").first()).toBeVisible()
  // A copy is changed and measured, so that the page itself stays as it is.
  const notes = await main.evaluate((main) =>
    [...main.querySelectorAll("table:has([data-reserved])")].map((table) => {
      const note = table.parentElement?.nextElementSibling
      const copy = note?.cloneNode(true) as HTMLElement
      note?.after(copy)
      const sentences = [...copy.querySelectorAll<HTMLElement>("p[data-text]")]
      const texts = sentences.map(({ dataset }) => dataset.text ?? "")
      // Every mix of sentences that are there and sentences that are away.
      const places = Array.from({ length: 2 ** texts.length }, (_, mix) => {
        sentences.forEach((sentence, i) => {
          sentence.textContent = (mix >> i) & 1 ? (texts[i] ?? "") : ""
        })
        const top = copy.getBoundingClientRect().top
        return [...copy.children, copy]
          .map((each) => each.getBoundingClientRect())
          .map((box) => `${box.top - top} to ${box.bottom - top}`)
          .join(", ")
      })
      copy.remove()
      return { texts, places }
    })
  )
  expect(notes).toHaveLength(1)
  for (const { texts, places } of notes) {
    expect(texts).toHaveLength(2)
    expect(places).toHaveLength(4)
    expect(new Set(places).size, places.join("\n")).toBe(1)
  }
})

test("the prices to buy and sell at fit on a small phone, also when Bitcoin has six digits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await openPractice(page, "/kit")
  for (const name of ["Sample picks", "Sample picks above $100,000"]) {
    const picks = page.getByRole("group", { name, exact: true })
    await expect(picks.getByRole("row").nth(1)).toBeVisible()
    const { table, room } = await picks.evaluate((group) => ({
      table: group.scrollWidth,
      room: group.clientWidth,
    }))
    // As wide as on the page of the hourly levels, or the test would prove nothing about it.
    expect(room).toBe(328)
    expect(table, name).toBeLessThanOrEqual(room)
  }
})
