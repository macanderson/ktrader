-- What the registry keeps of an experiment since 1 January 2027: its growth and what followed
-- (src/experiments.ts), the way in that registered it, where one of the old record stood
-- (src/experiments-import.ts), and who asked for it again. Only new columns without a value, so
-- the version before goes on with the table. The app runs without them: CAN_WAIT in src/client.ts.
ALTER TABLE "ktrader"."experiments" ADD COLUMN "percent_a_day" double precision;--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "followed" jsonb;--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "registered_by" text;--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "imported" jsonb;--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "repeats" jsonb;