import { expect, it } from "vitest"

import { readSecrets } from "./secrets"

it("sorts the keys, and leaves out what the owner has not filled in", async () => {
  const asked: string[] = []
  const secrets = await readSecrets(
    (file, args) => {
      asked.push([file, ...args].join(" "))
      return Promise.resolve(
        JSON.stringify([
          ["/ktrader/stella/STELLA_TOKEN", "door"],
          ["/ktrader/stella/ANTHROPIC_API_KEY", "model\n"],
          ["/ktrader/stella/OPENROUTER_API_KEY", "-"],
          ["/ktrader/stella/GITHUB_APP_ID", "77"],
          ["/ktrader/stella/GITHUB_APP_KEY", "-"],
          ["/ktrader/stella/env/VERCEL_TOKEN", "deploys"],
        ])
      )
    },
    "/ktrader/stella",
    "us-east-2"
  )
  expect(secrets).toEqual({
    token: "door",
    models: { ANTHROPIC_API_KEY: "model" },
    app: null,
    env: { VERCEL_TOKEN: "deploys" },
  })
  expect(asked[0]).toMatch(
    /^aws ssm get-parameters-by-path --path \/ktrader\/stella --recursive --with-decryption /
  )
})
