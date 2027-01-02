CREATE TABLE "ktrader"."strategy_offers" (
	"version_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"explanation" text NOT NULL,
	"rule" jsonb NOT NULL,
	"rule_hash" text NOT NULL,
	"results" jsonb,
	"for_all_ts" timestamp with time zone,
	"updated_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "strategy_offers_version" CHECK ("ktrader"."strategy_offers"."version_id" ~ '^[^@]+@[1-9][0-9]*$'),
	CONSTRAINT "strategy_offers_hash" CHECK ("ktrader"."strategy_offers"."rule_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "strategy_offers_words" CHECK (btrim("ktrader"."strategy_offers"."name") <> '' and btrim("ktrader"."strategy_offers"."explanation") <> '')
);
--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_offers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."strategy_offers" AS PERMISSIVE FOR SELECT TO "ktrader_app" USING ((select nullif(current_setting('app.account_id', true), '')) is not null and ("ktrader"."strategy_offers"."for_all_ts" is not null or exists (select 1 from "ktrader"."strategy_shares" where "ktrader"."strategy_shares"."version_id" = "ktrader"."strategy_offers"."version_id" and "ktrader"."strategy_shares"."account_id" = (select nullif(current_setting('app.account_id', true), '')) and "ktrader"."strategy_shares"."ended_ts" is null)));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."strategy_offers" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);
--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_offers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- A tenant reads what was shared with it in words, what it made, and the hash by which its bot knows the rule.
-- Not the rule itself: a query for that is refused.
GRANT SELECT ("version_id", "name", "explanation", "rule_hash", "results", "for_all_ts", "updated_ts") ON "ktrader"."strategy_offers" TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "ktrader"."strategy_offers" TO "ktrader_operator";
