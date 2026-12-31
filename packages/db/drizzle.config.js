import { defineConfig } from "drizzle-kit"

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
  // The deploy step (scripts/migrate.ts) applies migrations and keeps the same log (see src/client.ts).
  migrations: { schema: "drizzle", table: "ktrader_migrations" },
})
