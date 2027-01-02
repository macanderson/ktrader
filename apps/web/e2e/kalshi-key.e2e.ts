/**
 * The page for a person's own Kalshi key, as somebody uses it: a file, a paste, a refusal, a saved
 * key. The server of the tests has no database and asks Kalshi nothing, so the answers are
 * made up here. What the server itself does is in `server/kalshi-key.test.ts`.
 * `E2E_SHOTS=<folder>` keeps a picture of each state for a pull request.
 */
import { generateKeyPairSync } from "node:crypto"

import { expect, type Page } from "@playwright/test"

import type {
  KalshiKeyAnswer,
  KalshiKeyReading,
  KeyFacts,
} from "../lib/kalshi-key"

import { accessibilityProblems, test, watched } from "./support"

const ID = "1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d"
// Made for this run alone. It opens nothing.
const PEM = generateKeyPairSync("ed25519")
  .privateKey.export({ format: "pem", type: "pkcs8" })
  .toString()
const SECRET = PEM.split("\n")[1] ?? ""
const FILE = {
  ...{ name: "ktrader.txt", mimeType: "text/plain" },
  buffer: Buffer.from(PEM),
}

const NOTHING: KalshiKeyReading = {
  ...{ key: null, lacks: null, lockSetting: null, usesServerKey: true },
}
const FACTS: KeyFacts = {
  type: "ed25519",
  ...{ hint: "1a2b…5c6d", trades: true, subaccount: null },
}
const AT = Date.UTC(2027, 0, 2, 15, 30)
const SAVED: KalshiKeyReading = {
  ...NOTHING,
  key: { ...FACTS, addedTs: AT, workedTs: AT, isRefused: false },
}

/** The page, with `answer` in place of the server. Gives back what was sent. */
async function open(
  page: Page,
  answer: (kind: string) => { status: number; body: unknown },
  first = NOTHING
): Promise<Record<string, string>[]> {
  const sent: Record<string, string>[] = []
  await page.route("**/api/kalshi/key", async (route) => {
    const body = route.request().postDataJSON() as Record<string, string> | null
    if (body) sent.push(body)
    const { status, body: json } = body
      ? answer(body.kind ?? "")
      : { status: 200, body: first }
    await route.fulfill({ status, json })
  })
  await page.goto("/settings/kalshi?practice")
  await expect(page.getByText("Loading settings")).toHaveCount(0)
  return sent
}
const give = async (page: Page): Promise<void> => {
  await page.getByLabel("API key ID", { exact: true }).fill(ID)
  await page.getByLabel("Private key", { exact: true }).setInputFiles(FILE)
}
async function look(page: Page, name: string): Promise<void> {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    ),
    "wider than the screen"
  ).toBeLessThanOrEqual(0)
  expect(await accessibilityProblems(page)).toEqual([])
  if (process.env.E2E_SHOTS) {
    // Or the bar at the top would stand in the middle of the picture.
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/${name}-${test.info().project.name}.png`,
      fullPage: true,
    })
  }
}
/** The key is nowhere in the page or in what the browser keeps. */
const expectForgotten = async (page: Page): Promise<void> => {
  const kept = await page.evaluate(() =>
    [
      document.documentElement.outerHTML,
      ...[...document.querySelectorAll("textarea, input")].map(
        (field) => (field as HTMLInputElement).value
      ),
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    ].join("\n")
  )
  expect(kept).not.toContain(SECRET)
}

test("a key is added from its file, shown without its content, replaced and removed", async ({
  page,
}) => {
  const sent = await open(page, (kind) => ({
    status: 200,
    body: {
      checked: kind === "remove" ? null : FACTS,
      now: kind === "save" ? SAVED : NOTHING,
    } satisfies KalshiKeyAnswer,
  }))
  const save = page.getByRole("button", { name: "Check and save" })
  await expect(save).toBeDisabled()
  await look(page, "empty")
  await give(page)
  await page.getByRole("button", { name: "Only check" }).click()
  await expect(
    page.getByText("This key works. Can read and trade. It is not saved yet.")
  ).toBeVisible()
  await look(page, "checked")
  await save.click()
  await expect(page.getByText("This key works, and it is saved.")).toBeVisible()
  await expect(page.getByText("1a2b…5c6d")).toBeVisible()
  await expect(page.getByText("Ed25519", { exact: true })).toBeVisible()
  await expect(page.getByLabel("API key ID", { exact: true })).toHaveCount(0)
  await expectForgotten(page)
  await look(page, "saved")
  const given = { keyId: ID, privateKey: PEM, publicKey: "" }
  expect(sent).toEqual([
    { kind: "check", ...given },
    { kind: "save", ...given },
  ])

  await page.getByRole("button", { name: "Replace" }).click()
  await expect(page.getByLabel("API key ID", { exact: true })).toHaveValue("")
  await page.getByRole("button", { name: "Cancel" }).click()
  await page.getByRole("button", { name: "Remove" }).click()
  await expect(page.getByText("Removed the key from ktrader.")).toBeVisible()
  expect(sent.at(-1)).toEqual({ kind: "remove" })
})

// The browser logs an answer of 400, so this one starts from `watched`.
watched("a refusal stands at the field it is about", async ({ page }) => {
  const error =
    "This is the public key. Kalshi has that one already. ktrader needs the private key: its first line says PRIVATE KEY."
  await open(page, () => ({
    status: 400,
    body: { reason: "bad_private_key", error },
  }))
  await page.getByLabel("API key ID", { exact: true }).fill(ID)
  await page
    .getByRole("button", { name: "Paste the text instead: Private key" })
    .click()
  const field = page.getByLabel("Private key", { exact: true })
  await field.fill("-----BEGIN PUBLIC KEY-----")
  await page.getByRole("button", { name: "Check and save" }).click()
  await expect(field).toHaveAccessibleDescription(error)
  // What was typed is still there to be put right.
  await expect(page.getByLabel("API key ID", { exact: true })).toHaveValue(ID)
  await look(page, "refused")
})

test("whoever runs a server without a lock is told which setting is missing", async ({
  page,
}) => {
  await open(page, () => ({ status: 500, body: {} }), {
    ...NOTHING,
    ...{ lacks: "lock", lockSetting: "VAULT_PUBLIC_KEY" },
  })
  await expect(page.getByText("Set VAULT_PUBLIC_KEY")).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Check and save" })
  ).toHaveCount(0)
  await look(page, "no-lock")
})
