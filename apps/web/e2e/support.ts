import AxeBuilder from "@axe-core/playwright"
import { expect, test as base } from "@playwright/test"
import type { Locator, Page, Request } from "@playwright/test"

/** The page of Bitcoin's 15-minute contract, which has the clock and the call in the status bar. */
export const UP_DOWN = "/markets/btc-updown-15"
/** The page of its hourly price levels. */
export const LEVELS = "/markets/btc-above-60"

/** The pages that show live prices. */
export const PAGES = [
  { name: "Up or down", path: UP_DOWN, loading: "Loading this market" },
  { name: "Levels", path: LEVELS, loading: "Loading this market" },
  {
    name: "Ranges",
    path: "/markets/btc-range-60",
    loading: "Loading this market",
  },
  { name: "Flow", path: "/flow", loading: "Loading trades" },
] as const

export const SCHEMES = ["light", "dark"] as const

/**
 * Every test of a browser starts from this one: `test` below, or this itself where a page is meant
 * to be refused something (`e2e/content-policy-everywhere.test.ts`). It fails when the content
 * policy (`server/headers.ts`) stopped something. `blocked` holds the browser's reports, of every
 * page of the test, of their workers, and also when a library caught the error by itself.
 * `mustBlock` turns it around: for a hostile script, the test fails when nothing was stopped.
 */
export const watched = base.extend<{ blocked: string[]; mustBlock: boolean }>({
  mustBlock: [false, { option: true }],
  blocked: [
    async ({ context, mustBlock }, use) => {
      const blocked: string[] = []
      context.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/session/csp")
          blocked.push(request.postData() ?? "")
      })
      await use(blocked)
      if (mustBlock) return expect(blocked).not.toEqual([])
      expect(blocked, "stopped by the content policy").toEqual([])
    },
    { auto: true },
  ],
})

/**
 * Whether a request began in a document that the page has left since, by a link or a reload. The
 * browser ends what is still open then, such as the live stream. Chromium 161 reports that, and 159
 * did not. A request that the app drops while its document stays is none of these.
 *
 * The document lives on until the next one is there, and begins requests until then. It may also
 * change its own address in that time, as Next.js does when it starts: that is no new document. Before
 * a reload both have the same address, and only the server's answer says that the new one is there.
 */
function endedByLeaving(page: Page): (request: Request) => boolean {
  const ofThisDocument = new Set<Request>()
  const left = new WeakSet<Request>()
  let next: Request | null = null
  const isSame = (a: string, b: string) => a.split("#")[0] === b.split("#")[0]
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      next = request
      for (const earlier of ofThisDocument) left.add(earlier)
      ofThisDocument.clear()
    } else if (next) left.add(request)
    else ofThisDocument.add(request)
  })
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame() || !next?.existingResponse()) return
    if (isSame(frame.url(), next.url())) next = null
  })
  // It was not left after all.
  page.on("requestfailed", (request) => {
    if (request === next) next = null
  })
  return (request) => left.has(request)
}

/**
 * Fails as `watched` does, and when the browser logged an error, a script threw, or a
 * request failed or was answered with an error.
 */
export const test = watched.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = []
      const isEnded = endedByLeaving(page)
      page.on("console", (message) => {
        if (message.type() === "error")
          problems.push(`console: ${message.text()}`)
      })
      page.on("pageerror", (error) => {
        // Playwright switches service workers off with a script of its own, which fails in a frame
        // without the app's origin (`e2e/library.e2e.ts`).
        if (/'serviceWorker'.*sandboxed/.test(error.message)) return
        problems.push(`script: ${error.message}`)
      })
      page.on("requestfailed", (request) => {
        const error = request.failure()?.errorText ?? ""
        // Ended by the page itself. Next.js cancels the rest of a page answer that it no longer needs,
        // and the chat ends its connection when it is closed or connects anew (`close` and
        // `connectAgain` in `lib/agent/link.ts`).
        const { pathname, searchParams } = new URL(request.url())
        if (
          error === "net::ERR_ABORTED" &&
          (searchParams.has("_rsc") ||
            pathname === "/api/agent/chat" ||
            isEnded(request))
        )
          return
        problems.push(`request failed: ${request.url()} ${error}`)
      })
      page.on("response", (response) => {
        if (response.status() >= 400)
          problems.push(`${response.status()}: ${response.url()}`)
      })
      await use(problems)
      expect(problems, "errors in the browser").toEqual([])
    },
    { auto: true },
  ],
})

/** Kept pages stay in the document, hidden, after moving on. Only what can be seen counts. */
export const seen = (locator: Locator): Locator =>
  locator.filter({ visible: true })

/**
 * On the sign-in page: from the field for an address to the one for the access key. A click before the scripts have
 * started does nothing.
 */
export async function showKey(page: Page): Promise<void> {
  const key = page.getByLabel("Access key", { exact: true })
  const mail = page.getByLabel("Email address", { exact: true })
  const way = page.getByRole("button", { name: "Use the access key" })
  await expect(key.or(mail)).toBeVisible()
  await expect(async () => {
    if (!(await key.isVisible())) await way.click({ timeout: 2_000 })
    await expect(key).toBeVisible({ timeout: 2_000 })
  }).toPass()
}

/** Every button that does something. The icons of `Explain` only say what a name means. */
export const buttons = (within: Locator): Locator =>
  within.getByRole("button", { name: /^(?!About )/ })

/**
 * The words behind the icon beside a name (`Explain` in packages/ui/src/kit/explain.tsx).
 * They are in no page until somebody opens it, so this opens it, reads and closes it again.
 */
export async function explained(
  within: Locator,
  about: string
): Promise<string> {
  await within
    .getByRole("button", { name: `About ${about}`, exact: true })
    .click()
  const words = within.page().getByRole("dialog", { name: about, exact: true })
  await expect(words).toBeVisible()
  const text = await words.innerText()
  await within.page().keyboard.press("Escape")
  await expect(words).toHaveCount(0)
  return text
}

/** The bar at the top of every page. */
export const statusBar = (page: Page): Locator =>
  seen(page.getByRole("banner")).first()

/** Bitcoin's price in the status bar, for example "$49,228.67". Only the pages above have it. */
export const bitcoin = (page: Page): Locator =>
  statusBar(page).getByText(/^\$\d{1,3}(,\d{3})*\.\d{2}$/)

/** Opens a page on the made-up market and waits until its numbers are there. */
export async function openPractice(page: Page, path: string): Promise<void> {
  await page.goto(`${path}?practice`)
  await expectLive(page)
}

const CLOCKS_ARE_SET = "clocks-are-set"

/** Runs in the page and in its worker. From now on the time is `ts`, and it goes on from there. */
function setClock(ts: number): void {
  const began = performance.now()
  Date.now = () => Math.round(ts + performance.now() - began)
}

/**
 * Opens a page on the made-up market as if it were `ts` now. The market follows
 * from the time, so the same `ts` brings the same prices in every run.
 *
 * The market is made in a worker, which has a clock of its own that `page.clock`
 * does not reach. What the page says to the worker waits until both clocks are
 * set, so the worker never sees the real time.
 */
export async function openPracticeAt(
  page: Page,
  path: string,
  ts: number
): Promise<void> {
  await page.addInitScript((clocksAreSet) => {
    const isSet = new Promise((resolve) =>
      window.addEventListener(clocksAreSet, resolve, { once: true })
    )
    window.Worker = class extends Worker {
      override postMessage(message: unknown): void {
        void isSet.then(() => super.postMessage(message))
      }
    }
  }, CLOCKS_ARE_SET)
  const [worker] = await Promise.all([
    page.waitForEvent("worker"),
    page.goto(`${path}?practice`),
  ])
  await worker.evaluate(setClock, ts)
  await page.evaluate(setClock, ts)
  await page.evaluate(
    (clocksAreSet) => window.dispatchEvent(new Event(clocksAreSet)),
    CLOCKS_ARE_SET
  )
  await expectLive(page)
}

/** The page has left the connecting state and says that its prices are made up. */
export async function expectLive(page: Page): Promise<void> {
  await expect(statusBar(page).getByText("Practice mode.")).toBeVisible()
  const { pathname } = new URL(page.url())
  if (PAGES.some(({ path }) => path === pathname))
    await expect(bitcoin(page)).toBeVisible()
  await expect(statusBar(page).getByText("Connecting")).toHaveCount(0)
  // The placeholders of every page are marked as a status.
  await expect(seen(page.getByRole("main").getByRole("status"))).toHaveCount(0)
}

/** Everything the page says, without the clocks: those change by themselves. */
export const wordsOf = (page: Page): Promise<string> =>
  seen(page.getByRole("main")).evaluate((main) => {
    const copy = main.cloneNode(true) as HTMLElement
    for (const clock of copy.querySelectorAll("[role=timer]")) clock.remove()
    return copy.innerText ?? copy.textContent ?? ""
  })

/**
 * Waits until nothing moves on the page any more. Call it before you measure or photograph
 * what is in a drawer: it is visible from the first frame on, and slides in for 450 ms more.
 */
export const atRest = (page: Page): Promise<unknown> =>
  page.evaluate(() =>
    // One that is taken away while it runs rejects, and one that repeats for ever never ends.
    Promise.allSettled(
      document
        .getAnimations()
        .filter((one) =>
          Number.isFinite(one.effect?.getComputedTiming().endTime)
        )
        .map(({ finished }) => finished)
    )
  )

/**
 * What the accessibility checker finds wrong, one line each. Empty when all is well.
 *
 * Transitions are off while it looks. A new call fades a button from one colour to
 * another, and in the middle of that the checker would measure a colour that is
 * there for a few frames only. Without the fade it measures the colours that stay.
 *
 * A dialog fades in with an animation, which that does not stop, so this waits for its
 * end. An animation that repeats for ever has no end and is not waited for.
 *
 * After a click on a link, Next sends the title of the new page after its content. The
 * checker would find a page without a title in between, so this waits for one.
 */
export async function accessibilityProblems(page: Page): Promise<string[]> {
  await expect(page).toHaveTitle(/\S/)
  const still = await page.evaluateHandle(async () => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync("*, ::before, ::after { transition: none !important }")
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
    // One that is taken away while it runs rejects. Then there is nothing to wait for.
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(
          ({ playState, effect }) =>
            playState === "running" &&
            effect?.getComputedTiming().endTime !== Infinity
        )
        .map(({ finished }) => finished)
    )
    return sheet
  })
  let { violations } = await new AxeBuilder({ page }).analyze()
  // A page that is read again in between, as after a change that was refused, can lose its
  // title for a moment too. One that does not get it back fails here.
  if (violations.some(({ id }) => id === "document-title")) {
    await expect(page).toHaveTitle(/\S/)
    ;({ violations } = await new AxeBuilder({ page }).analyze())
  }
  await still.evaluate((sheet) => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
      (each) => each !== sheet
    )
  })
  return violations.flatMap(({ id, help, nodes }) =>
    nodes.map(
      ({ target, failureSummary }) =>
        `${id} (${help}) at ${target.join(" ")}: ${failureSummary ?? ""}`
    )
  )
}
