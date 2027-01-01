import { expect, it } from "vitest"

import { openApi } from "./openapi"
import { listAll, NAMES } from "./registry"

it("describes each capability as it is listed", () => {
  const { paths } = openApi(listAll())
  expect(Object.keys(paths)).toHaveLength(NAMES.length)
  const [first] = listAll()
  expect(paths[`/api/capabilities/${first?.name}`]).toMatchObject({
    post: {
      operationId: first?.name,
      description: first?.description,
      requestBody: {
        content: { "application/json": { schema: first?.input } },
      },
    },
  })
})

it("holds no reference that leads out of a schema", () => {
  // Inside the document "#/$defs/..." of an input would point at the top of it.
  expect(JSON.stringify(listAll())).not.toContain("$ref")
})

it("has its address to itself", () => {
  // `/api/capabilities/openapi` is this document.
  expect(NAMES).not.toContain("openapi")
})
