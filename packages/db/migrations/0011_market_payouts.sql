-- What a contract paid on a market that Kalshi settled at a value between yes and no.
-- The app runs without this table: until it is here, the payouts wait in the document
-- store. It holds market data, the same for everyone, so no row belongs to an account.
CREATE TABLE "ktrader"."market_payouts" (
	"ticker" text PRIMARY KEY NOT NULL,
	"event_ticker" text NOT NULL,
	"series_ticker" text NOT NULL,
	"close_ts" timestamp with time zone NOT NULL,
	"payout" integer NOT NULL,
	"settled_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "market_payouts_payout" CHECK ("ktrader"."market_payouts"."payout" between 1 and 9999)
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "ktrader"."market_payouts" TO "ktrader_runtime";
