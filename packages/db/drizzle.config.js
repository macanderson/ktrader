import { defineConfig } from "drizzle-kit"

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
  // The app applies migrations itself and keeps the same log (see src/client.ts).
  migrations: { schema: "drizzle", table: "ktrader_migrations" },
})
