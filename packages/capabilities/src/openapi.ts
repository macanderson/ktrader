/**
 * The HTTP door as an OpenAPI document, made from the list of capabilities, so that it can
 * never say something else than the list does.
 */
import type { Listed } from "./capability"

const json = (schema: object) => ({ "application/json": { schema } })

const refusal = (description: string) => ({
  description,
  content: json({ $ref: "#/components/schemas/Refusal" }),
})

const Refusal = {
  type: "object",
  required: ["reason", "error"],
  properties: {
    reason: {
      type: "string",
      description: "One word for the program. It never changes its meaning.",
    },
    error: {
      type: "string",
      description: "What is in the way and what to do now, in a sentence.",
    },
  },
}

const Done = {
  type: "object",
  required: ["kind", "value"],
  properties: {
    kind: { const: "done" },
    value: { description: "The answer. Of a change: what was done." },
    approval: {
      type: "object",
      description: "Only of a change: its entry in the log of changes.",
    },
  },
}

const pathOf = ({ name, title, description, effect, input }: Listed) => ({
  post: {
    operationId: name,
    summary: title,
    description,
    tags: [effect],
    requestBody: { required: true, content: json(input) },
    responses: {
      200: {
        description: "It is done.",
        content: json({ $ref: "#/components/schemas/Done" }),
      },
      429: refusal("Too often. The header Retry-After says how long to wait."),
      default: refusal("It was not done."),
    },
  },
})

export const openApi = (capabilities: readonly Listed[]) => ({
  openapi: "3.1.0",
  info: {
    title: "ktrader",
    version: "1",
    description:
      "Each capability is one address. A change happens at once and is written down.",
  },
  security: [{ token: [] }],
  paths: Object.fromEntries(
    capabilities.map((one) => [`/api/capabilities/${one.name}`, pathOf(one)])
  ),
  components: {
    securitySchemes: { token: { type: "http", scheme: "bearer" } },
    schemas: { Refusal, Done },
  },
})
