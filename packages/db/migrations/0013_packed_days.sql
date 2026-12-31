-- The old days of the journal that left the database for files (src/journal-packed.ts). A day
-- is written here in the transaction that removes its rows. No row belongs to an account.
CREATE TABLE "ktrader"."packed_days" (
	"day" timestamp with time zone PRIMARY KEY NOT NULL
);
--> statement-breakpoint
GRANT SELECT, INSERT ON "ktrader"."packed_days" TO "ktrader_runtime";
--> statement-breakpoint
-- To let new rows use the space of the removed ones: `freeSpace`. Before Postgres 17 only
-- the owner of a table could do it.
DO $$ BEGIN
	IF current_setting('server_version_num')::int >= 170000 THEN
		GRANT MAINTAIN ON "ktrader"."predictions", "ktrader"."tier_results", "ktrader"."whale_orders" TO "ktrader_runtime";
	END IF;
END $$;
