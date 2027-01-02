// Written by scripts/embed-migrations.mjs from the migrations folder. Do not edit.

export interface Migration {
  tag: string
  /** Epoch milliseconds. Migrations are applied in this order. */
  when: number
  sql: string
}

export const MIGRATIONS: readonly Migration[] = [
  {
    tag: "0000_init",
    when: 1798431998670,
    sql: `CREATE SCHEMA "ktrader";
--> statement-breakpoint
CREATE TABLE "ktrader"."alerts" (
	"user_id" text NOT NULL,
	"id" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"alert" jsonb NOT NULL,
	CONSTRAINT "alerts_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "ktrader"."api_credentials" (
	"user_id" text NOT NULL,
	"vault_entry" text NOT NULL,
	"exchange" text NOT NULL,
	"permission" text NOT NULL,
	"created_ts" timestamp with time zone NOT NULL,
	"checked_ts" timestamp with time zone,
	CONSTRAINT "api_credentials_user_id_vault_entry_pk" PRIMARY KEY("user_id","vault_entry")
);
--> statement-breakpoint
CREATE TABLE "ktrader"."bot_equity" (
	"user_id" text NOT NULL,
	"run_id" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"pnl" bigint NOT NULL,
	CONSTRAINT "bot_equity_user_id_run_id_ts_pk" PRIMARY KEY("user_id","run_id","ts")
);
--> statement-breakpoint
CREATE TABLE "ktrader"."bot_fills" (
	"user_id" text NOT NULL,
	"run_id" text NOT NULL,
	"id" text NOT NULL,
	"order_id" text NOT NULL,
	"client_id" text NOT NULL,
	"ticker" text NOT NULL,
	"book" text NOT NULL,
	"price" integer NOT NULL,
	"qty" bigint NOT NULL,
	"maker" boolean NOT NULL,
	"fee" bigint NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	CONSTRAINT "bot_fills_user_id_run_id_id_pk" PRIMARY KEY("user_id","run_id","id")
);
--> statement-breakpoint
CREATE TABLE "ktrader"."bot_orders" (
	"user_id" text NOT NULL,
	"run_id" text NOT NULL,
	"client_id" text NOT NULL,
	"order_id" text,
	"ticker" text NOT NULL,
	"book" text NOT NULL,
	"price" integer NOT NULL,
	"qty" bigint NOT NULL,
	"tif" text NOT NULL,
	"post_only" boolean NOT NULL,
	"reduce_only" boolean NOT NULL,
	"expires_ts" timestamp with time zone,
	"reason" text NOT NULL,
	"status" text NOT NULL,
	"filled_qty" bigint NOT NULL,
	"avg_price" double precision,
	"fees" bigint NOT NULL,
	"created_ts" timestamp with time zone NOT NULL,
	"updated_ts" timestamp with time zone NOT NULL,
	"error" text,
	CONSTRAINT "bot_orders_user_id_run_id_client_id_pk" PRIMARY KEY("user_id","run_id","client_id")
);
--> statement-breakpoint
CREATE TABLE "ktrader"."bot_runs" (
	"user_id" text NOT NULL,
	"id" text NOT NULL,
	"mode" text NOT NULL,
	"plan" jsonb NOT NULL,
	"limits" jsonb NOT NULL,
	"started_ts" timestamp with time zone NOT NULL,
	"updated_ts" timestamp with time zone NOT NULL,
	"ended_ts" timestamp with time zone,
	"stop_reason" text,
	"pnl" bigint NOT NULL,
	"fees" bigint NOT NULL,
	CONSTRAINT "bot_runs_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "ktrader"."news_items" (
	"id" text PRIMARY KEY NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"seen_ts" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"impact" smallint NOT NULL,
	"topics" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ktrader"."outcomes" (
	"ticker" text PRIMARY KEY NOT NULL,
	"event_ticker" text NOT NULL,
	"series_ticker" text NOT NULL,
	"kind" text NOT NULL,
	"open_ts" timestamp with time zone NOT NULL,
	"close_ts" timestamp with time zone NOT NULL,
	"floor_strike" double precision,
	"cap_strike" double precision,
	"settled_at" double precision,
	"result" text NOT NULL,
	"volume" double precision NOT NULL,
	"settled_ts" timestamp with time zone NOT NULL,
	"recorded_ts" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ktrader"."predictions" (
	"ts" timestamp with time zone NOT NULL,
	"close_ts" timestamp with time zone NOT NULL,
	"floor_strike" double precision,
	"cap_strike" double precision,
	"index_value" double precision,
	"model" double precision NOT NULL,
	"market" double precision,
	"blended" double precision NOT NULL,
	"edge" double precision,
	"contracts" double precision,
	"price" integer,
	"max_price" integer,
	"bid" integer,
	"ask" integer,
	"feature_version" integer NOT NULL,
	"minute" integer NOT NULL,
	"verdict" text NOT NULL,
	"side" text,
	"ticker" text NOT NULL,
	"event_ticker" text NOT NULL,
	"series_ticker" text NOT NULL,
	"kind" text NOT NULL,
	"index_source" text NOT NULL,
	"model_version" text NOT NULL,
	"features" double precision[] NOT NULL,
	CONSTRAINT "predictions_ticker_minute_pk" PRIMARY KEY("ticker","minute")
);
--> statement-breakpoint
CREATE TABLE "ktrader"."saved_rules" (
	"user_id" text NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"rule" jsonb NOT NULL,
	"rule_hash" text NOT NULL,
	"created_ts" timestamp with time zone NOT NULL,
	"updated_ts" timestamp with time zone NOT NULL,
	"committed_ts" timestamp with time zone,
	CONSTRAINT "saved_rules_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "ktrader"."settings" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "settings_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "ktrader"."tier_results" (
	"ticker" text NOT NULL,
	"tier" text NOT NULL,
	"close_ts" timestamp with time zone NOT NULL,
	"orders" integer NOT NULL,
	"yes" bigint NOT NULL,
	"no" bigint NOT NULL,
	"profit" bigint NOT NULL,
	"after_60s" double precision,
	"recorded_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "tier_results_ticker_tier_pk" PRIMARY KEY("ticker","tier")
);
--> statement-breakpoint
CREATE TABLE "ktrader"."trials" (
	"user_id" text NOT NULL,
	"id" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"dataset_id" text NOT NULL,
	"dataset_version" text NOT NULL,
	"rule_hash" text NOT NULL,
	"rule" jsonb NOT NULL,
	"reaction" jsonb NOT NULL,
	"locked" boolean NOT NULL,
	"stats" jsonb NOT NULL,
	"verdict" text NOT NULL,
	CONSTRAINT "trials_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "ktrader"."users" (
	"id" text PRIMARY KEY NOT NULL,
	"role" text NOT NULL,
	"created_ts" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ktrader"."whale_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"ticker" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"taker" text NOT NULL,
	"qty" bigint NOT NULL,
	"avg_price" double precision NOT NULL,
	"worst_price" integer NOT NULL,
	"cost" bigint NOT NULL,
	"effective" bigint NOT NULL,
	"tier" text NOT NULL,
	"prints" integer NOT NULL,
	"levels" integer NOT NULL,
	"sweep" boolean NOT NULL,
	"tail" boolean NOT NULL,
	"direction" smallint NOT NULL,
	"ms_to_close" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ktrader"."alerts" ADD CONSTRAINT "alerts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" ADD CONSTRAINT "api_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_equity" ADD CONSTRAINT "bot_equity_user_id_run_id_bot_runs_user_id_id_fk" FOREIGN KEY ("user_id","run_id") REFERENCES "ktrader"."bot_runs"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD CONSTRAINT "bot_fills_user_id_run_id_bot_runs_user_id_id_fk" FOREIGN KEY ("user_id","run_id") REFERENCES "ktrader"."bot_runs"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_user_id_run_id_bot_runs_user_id_id_fk" FOREIGN KEY ("user_id","run_id") REFERENCES "ktrader"."bot_runs"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ADD CONSTRAINT "bot_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."saved_rules" ADD CONSTRAINT "saved_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."settings" ADD CONSTRAINT "settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."trials" ADD CONSTRAINT "trials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alerts_ts" ON "ktrader"."alerts" USING btree ("user_id","ts");--> statement-breakpoint
CREATE INDEX "news_items_ts" ON "ktrader"."news_items" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "predictions_ts" ON "ktrader"."predictions" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "predictions_trades" ON "ktrader"."predictions" USING btree ("ts") WHERE "ktrader"."predictions"."verdict" = 'trade';--> statement-breakpoint
CREATE INDEX "tier_results_close_ts" ON "ktrader"."tier_results" USING btree ("close_ts");--> statement-breakpoint
CREATE INDEX "trials_rules" ON "ktrader"."trials" USING btree ("user_id","dataset_id","rule_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "trials_one_locked_look" ON "ktrader"."trials" USING btree ("user_id","dataset_id","rule_hash") WHERE "ktrader"."trials"."locked";--> statement-breakpoint
CREATE INDEX "whale_orders_ts" ON "ktrader"."whale_orders" USING btree ("ts");`,
  },
  {
    tag: "0001_allowed_values",
    when: 1798491640247,
    sql: `-- The words, prices and quantities that the app writes are now the only ones the
-- database takes, and what was traded can no longer go with the person or the run.
--
-- NOT VALID: only new rows are looked at here, so the tables are locked for a
-- moment and not for as long as it takes to read them. 0002 looks at the old rows.
ALTER TABLE "ktrader"."bot_equity" DROP CONSTRAINT "bot_equity_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" DROP CONSTRAINT "bot_fills_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" DROP CONSTRAINT "bot_orders_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" DROP CONSTRAINT "bot_runs_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_equity" ADD CONSTRAINT "bot_equity_user_id_run_id_bot_runs_user_id_id_fk" FOREIGN KEY ("user_id","run_id") REFERENCES "ktrader"."bot_runs"("user_id","id") ON DELETE restrict ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD CONSTRAINT "bot_fills_user_id_run_id_bot_runs_user_id_id_fk" FOREIGN KEY ("user_id","run_id") REFERENCES "ktrader"."bot_runs"("user_id","id") ON DELETE restrict ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_user_id_run_id_bot_runs_user_id_id_fk" FOREIGN KEY ("user_id","run_id") REFERENCES "ktrader"."bot_runs"("user_id","id") ON DELETE restrict ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ADD CONSTRAINT "bot_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE restrict ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" ADD CONSTRAINT "api_credentials_exchange" CHECK ("ktrader"."api_credentials"."exchange" in ('kalshi', 'kalshi_demo')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" ADD CONSTRAINT "api_credentials_permission" CHECK ("ktrader"."api_credentials"."permission" in ('read', 'trade')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD CONSTRAINT "bot_fills_book" CHECK ("ktrader"."bot_fills"."book" in ('bid', 'ask')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD CONSTRAINT "bot_fills_price" CHECK ("ktrader"."bot_fills"."price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD CONSTRAINT "bot_fills_qty" CHECK ("ktrader"."bot_fills"."qty" >= 0) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_book" CHECK ("ktrader"."bot_orders"."book" in ('bid', 'ask')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_tif" CHECK ("ktrader"."bot_orders"."tif" in ('ioc', 'gtc')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_status" CHECK ("ktrader"."bot_orders"."status" in ('pending', 'resting', 'filled', 'canceled', 'rejected', 'unknown')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_price" CHECK ("ktrader"."bot_orders"."price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_avg_price" CHECK ("ktrader"."bot_orders"."avg_price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_filled_qty" CHECK ("ktrader"."bot_orders"."filled_qty" >= 0 and "ktrader"."bot_orders"."filled_qty" <= "ktrader"."bot_orders"."qty") NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ADD CONSTRAINT "bot_runs_mode" CHECK ("ktrader"."bot_runs"."mode" in ('paper', 'demo', 'live')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ADD CONSTRAINT "bot_runs_stop_reason" CHECK ("ktrader"."bot_runs"."stop_reason" in ('stopped_by_owner', 'daily_loss', 'total_loss', 'drawdown', 'stale_data', 'too_many_errors', 'unknown_order', 'position_mismatch', 'expired', 'shutdown')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."news_items" ADD CONSTRAINT "news_items_impact" CHECK ("ktrader"."news_items"."impact" in (1, 2, 3)) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."news_items" ADD CONSTRAINT "news_items_topics" CHECK ("ktrader"."news_items"."topics" <@ array['rates', 'inflation', 'jobs', 'regulation', 'exchange', 'network', 'options', 'politics', 'market']::text[]) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" ADD CONSTRAINT "outcomes_kind" CHECK ("ktrader"."outcomes"."kind" in ('updown', 'above', 'range', 'other')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" ADD CONSTRAINT "outcomes_result" CHECK ("ktrader"."outcomes"."result" in ('yes', 'no')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" ADD CONSTRAINT "outcomes_volume" CHECK ("ktrader"."outcomes"."volume" >= 0) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_verdict" CHECK ("ktrader"."predictions"."verdict" in ('trade', 'fair_price', 'unproven', 'no_quote', 'wide_spread', 'stale_data', 'just_opened', 'closing', 'news_window', 'no_room')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_side" CHECK ("ktrader"."predictions"."side" in ('yes', 'no')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_kind" CHECK ("ktrader"."predictions"."kind" in ('updown', 'above', 'range', 'other')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_index_source" CHECK ("ktrader"."predictions"."index_source" in ('official', 'estimate')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_price" CHECK ("ktrader"."predictions"."price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_max_price" CHECK ("ktrader"."predictions"."max_price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_bid" CHECK ("ktrader"."predictions"."bid" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_ask" CHECK ("ktrader"."predictions"."ask" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_contracts" CHECK ("ktrader"."predictions"."contracts" >= 0) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."tier_results" ADD CONSTRAINT "tier_results_tier" CHECK ("ktrader"."tier_results"."tier" in ('retail', 'mid', 'whale', 'mega')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."trials" ADD CONSTRAINT "trials_verdict" CHECK ("ktrader"."trials"."verdict" in ('loses', 'too_few', 'could_be_luck', 'promising')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."users" ADD CONSTRAINT "users_role" CHECK ("ktrader"."users"."role" in ('owner', 'member')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_taker" CHECK ("ktrader"."whale_orders"."taker" in ('yes', 'no')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_tier" CHECK ("ktrader"."whale_orders"."tier" in ('retail', 'mid', 'whale', 'mega')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_direction" CHECK ("ktrader"."whale_orders"."direction" in (-1, 0, 1)) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_avg_price" CHECK ("ktrader"."whale_orders"."avg_price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_worst_price" CHECK ("ktrader"."whale_orders"."worst_price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_qty" CHECK ("ktrader"."whale_orders"."qty" >= 0) NOT VALID;`,
  },
  {
    tag: "0002_validate_allowed_values",
    when: 1798491651205,
    sql: `-- Looks at the rows from before 0001. The app can go on writing while this reads.
-- When it fails it names the rule. Nothing is lost then: new rows are checked
-- already, and it can be run again when the old row has been put right.
ALTER TABLE "ktrader"."bot_equity" VALIDATE CONSTRAINT "bot_equity_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" VALIDATE CONSTRAINT "bot_fills_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" VALIDATE CONSTRAINT "bot_runs_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" VALIDATE CONSTRAINT "api_credentials_exchange";
--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" VALIDATE CONSTRAINT "api_credentials_permission";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" VALIDATE CONSTRAINT "bot_fills_book";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" VALIDATE CONSTRAINT "bot_fills_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" VALIDATE CONSTRAINT "bot_fills_qty";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_book";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_tif";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_status";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_avg_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_filled_qty";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" VALIDATE CONSTRAINT "bot_runs_mode";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" VALIDATE CONSTRAINT "bot_runs_stop_reason";
--> statement-breakpoint
ALTER TABLE "ktrader"."news_items" VALIDATE CONSTRAINT "news_items_impact";
--> statement-breakpoint
ALTER TABLE "ktrader"."news_items" VALIDATE CONSTRAINT "news_items_topics";
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" VALIDATE CONSTRAINT "outcomes_kind";
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" VALIDATE CONSTRAINT "outcomes_result";
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" VALIDATE CONSTRAINT "outcomes_volume";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_verdict";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_side";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_kind";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_index_source";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_max_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_bid";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_ask";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_contracts";
--> statement-breakpoint
ALTER TABLE "ktrader"."tier_results" VALIDATE CONSTRAINT "tier_results_tier";
--> statement-breakpoint
ALTER TABLE "ktrader"."trials" VALIDATE CONSTRAINT "trials_verdict";
--> statement-breakpoint
ALTER TABLE "ktrader"."users" VALIDATE CONSTRAINT "users_role";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_taker";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_tier";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_direction";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_avg_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_worst_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_qty";`,
  },
  {
    tag: "0003_saved_pick",
    when: 1798505640951,
    sql: `-- What the card said about a contract, saved with each prediction, so that it can be
-- scored once the result is known. Rows from before stay without a pick.
--
-- The columns are empty, so adding them takes a moment. NOT VALID: only new rows are
-- looked at here. 0004 looks at the old ones.
ALTER TABLE "ktrader"."predictions" ADD COLUMN "pick_buy_up_to" integer;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "pick_sell_from" integer;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "pick_finish" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "pick_side" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "pick_confidence" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_finish" CHECK ("ktrader"."predictions"."pick_finish" in ('yes', 'no')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_side" CHECK ("ktrader"."predictions"."pick_side" in ('yes', 'no')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_confidence" CHECK ("ktrader"."predictions"."pick_confidence" in ('against', 'unproven', 'unknown', 'margin', 'backed')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_buy_up_to" CHECK ("ktrader"."predictions"."pick_buy_up_to" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_sell_from" CHECK ("ktrader"."predictions"."pick_sell_from" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_whole" CHECK (num_nulls("ktrader"."predictions"."pick_finish", "ktrader"."predictions"."pick_side", "ktrader"."predictions"."pick_confidence") = 0 or num_nonnulls("ktrader"."predictions"."pick_finish", "ktrader"."predictions"."pick_side", "ktrader"."predictions"."pick_confidence", "ktrader"."predictions"."pick_buy_up_to", "ktrader"."predictions"."pick_sell_from") = 0) NOT VALID;
`,
  },
  {
    tag: "0004_validate_saved_pick",
    when: 1798505641178,
    sql: `-- Reads the old rows once, without holding up the app.
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_finish";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_side";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_confidence";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_buy_up_to";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_sell_from";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_whole";
`,
  },
  {
    tag: "0005_platform_roles",
    when: 1798517805133,
    sql: `-- The two roles that customers' rows are read with. Nobody can sign in as one: the
-- app signs in with a login of its own and takes a role for one transaction
-- (src/tenancy.ts). Neither of them can get around a policy.
--
-- Roles belong to the whole server, so they may be there already. The two logins of
-- scripts/logins.sql are made here if that file has not run yet, as it makes them:
-- the next migrations name them. They cannot sign in until they get a password.
DO $$
DECLARE
	name text;
BEGIN
	FOREACH name IN ARRAY ARRAY['ktrader_app', 'ktrader_operator', 'ktrader_runtime', 'ktrader_migrator'] LOOP
		IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = name) THEN
			EXECUTE format('CREATE ROLE %I NOLOGIN', name)
				|| CASE name WHEN 'ktrader_migrator' THEN ' CREATEROLE' ELSE '' END;
		END IF;
	END LOOP;
END $$;
--> statement-breakpoint
-- A login gets what the two may do only while it has taken one. Otherwise the policy
-- for operators would hold for it at all times. Saying so takes Postgres 16: an older
-- one stops here and changes nothing.
GRANT "ktrader_app", "ktrader_operator" TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
--> statement-breakpoint
GRANT "ktrader_app", "ktrader_operator" TO "ktrader_runtime", "ktrader_migrator" WITH INHERIT FALSE, SET TRUE;
--> statement-breakpoint
GRANT USAGE ON SCHEMA "ktrader" TO "ktrader_app", "ktrader_operator", "ktrader_runtime";
`,
  },
  {
    tag: "0006_platform_tables",
    when: 1798517805923,
    sql: `CREATE TABLE "ktrader"."accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"state" text NOT NULL,
	"created_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "accounts_id" CHECK ("ktrader"."accounts"."id" <> ''),
	CONSTRAINT "accounts_state" CHECK ("ktrader"."accounts"."state" in ('active', 'suspended', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "ktrader"."accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."access_grants" (
	"account_id" text NOT NULL,
	"id" text NOT NULL,
	"feature" text NOT NULL,
	"contract_type_id" text NOT NULL,
	"strategy_id" text,
	"from_ts" timestamp with time zone NOT NULL,
	"until_ts" timestamp with time zone,
	"source" text NOT NULL,
	CONSTRAINT "access_grants_account_id_id_pk" PRIMARY KEY("account_id","id"),
	CONSTRAINT "access_grants_feature" CHECK ("ktrader"."access_grants"."feature" in ('signals', 'bot', 'strategy')),
	CONSTRAINT "access_grants_source" CHECK ("ktrader"."access_grants"."source" in ('subscription', 'operator')),
	CONSTRAINT "access_grants_strategy" CHECK (("ktrader"."access_grants"."feature" = 'strategy') = ("ktrader"."access_grants"."strategy_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "ktrader"."access_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."audit_log" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"account_id" text,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"target" text,
	"ts" timestamp with time zone DEFAULT date_trunc('milliseconds', clock_timestamp()) NOT NULL,
	"detail" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ktrader"."audit_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."billing_events" (
	"id" text PRIMARY KEY NOT NULL,
	"received_ts" timestamp with time zone NOT NULL,
	"handled_ts" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ktrader"."billing_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."bot_control" (
	"account_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"version" bigint NOT NULL,
	"updated_ts" timestamp with time zone NOT NULL,
	"body" jsonb NOT NULL,
	CONSTRAINT "bot_control_account_id_bot_id_pk" PRIMARY KEY("account_id","bot_id")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_control" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."bot_signal_log" (
	"account_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"seq" integer NOT NULL,
	"prev" text NOT NULL,
	"hash" text NOT NULL,
	"line" jsonb NOT NULL,
	CONSTRAINT "bot_signal_log_account_id_bot_id_seq_pk" PRIMARY KEY("account_id","bot_id","seq")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_signal_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."bot_state" (
	"account_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"version" bigint NOT NULL,
	"holder" text,
	"lease_until" timestamp with time zone NOT NULL,
	"body" jsonb NOT NULL,
	CONSTRAINT "bot_state_account_id_bot_id_pk" PRIMARY KEY("account_id","bot_id")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."bot_status" (
	"account_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"body" jsonb NOT NULL,
	CONSTRAINT "bot_status_account_id_bot_id_pk" PRIMARY KEY("account_id","bot_id")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_status" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."bots" (
	"account_id" text NOT NULL,
	"id" text NOT NULL,
	"contract_type_id" text NOT NULL,
	"connection_id" text,
	"mode" text NOT NULL,
	"limits" jsonb NOT NULL,
	"plan" jsonb,
	"state" text NOT NULL,
	CONSTRAINT "bots_account_id_id_pk" PRIMARY KEY("account_id","id"),
	CONSTRAINT "bots_mode" CHECK ("ktrader"."bots"."mode" in ('paper', 'demo', 'live')),
	CONSTRAINT "bots_state" CHECK ("ktrader"."bots"."state" in ('active', 'archived')),
	CONSTRAINT "bots_connection" CHECK ("ktrader"."bots"."mode" = 'paper' or "ktrader"."bots"."connection_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "ktrader"."bots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."consents" (
	"account_id" text NOT NULL,
	"user_id" text NOT NULL,
	"document" text NOT NULL,
	"version" text NOT NULL,
	"accepted_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "consents_account_id_user_id_document_version_pk" PRIMARY KEY("account_id","user_id","document","version")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."consents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."contract_type_state" (
	"contract_type_id" text PRIMARY KEY NOT NULL,
	"on_sale" boolean NOT NULL,
	"places" integer,
	"changed_ts" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ktrader"."contract_type_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."launch_gates" (
	"gate" text PRIMARY KEY NOT NULL,
	"open" boolean NOT NULL,
	"evidence" text,
	"changed_by" text NOT NULL,
	"changed_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "launch_gates_gate" CHECK ("ktrader"."launch_gates"."gate" in ('signals', 'bots', 'profit_share')),
	CONSTRAINT "launch_gates_evidence" CHECK (not "ktrader"."launch_gates"."open" or coalesce("ktrader"."launch_gates"."evidence", '') <> '')
);
--> statement-breakpoint
ALTER TABLE "ktrader"."launch_gates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."members" (
	"account_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "members_account_id_user_id_pk" PRIMARY KEY("account_id","user_id"),
	CONSTRAINT "members_role" CHECK ("ktrader"."members"."role" in ('owner', 'member'))
);
--> statement-breakpoint
ALTER TABLE "ktrader"."members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."prices" (
	"id" text PRIMARY KEY NOT NULL,
	"product_id" text NOT NULL,
	"kind" text NOT NULL,
	"interval" text NOT NULL,
	"amount_cents" integer,
	"share_bps" integer,
	"provider_price_id" text,
	"published_ts" timestamp with time zone,
	"retired_ts" timestamp with time zone,
	CONSTRAINT "prices_provider_price_id_unique" UNIQUE("provider_price_id"),
	CONSTRAINT "prices_kind" CHECK ("ktrader"."prices"."kind" in ('flat', 'profit_share', 'flat_and_profit_share')),
	CONSTRAINT "prices_interval" CHECK ("ktrader"."prices"."interval" in ('month', 'year')),
	CONSTRAINT "prices_amount" CHECK (case when "ktrader"."prices"."kind" = 'profit_share' then "ktrader"."prices"."amount_cents" is null else "ktrader"."prices"."amount_cents" is not null and "ktrader"."prices"."amount_cents" >= 0 end),
	CONSTRAINT "prices_share" CHECK (case when "ktrader"."prices"."kind" = 'flat' then coalesce("ktrader"."prices"."share_bps", 0) = 0 else "ktrader"."prices"."share_bps" is not null and "ktrader"."prices"."share_bps" between 1 and 10000 end)
);
--> statement-breakpoint
ALTER TABLE "ktrader"."prices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."product_grants" (
	"product_id" text NOT NULL,
	"feature" text NOT NULL,
	"contract_type_id" text NOT NULL,
	"strategy_id" text,
	CONSTRAINT "product_grants_feature" CHECK ("ktrader"."product_grants"."feature" in ('signals', 'bot', 'strategy')),
	CONSTRAINT "product_grants_strategy" CHECK (("ktrader"."product_grants"."feature" = 'strategy') = ("ktrader"."product_grants"."strategy_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "ktrader"."product_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."products" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"state" text NOT NULL,
	CONSTRAINT "products_state" CHECK ("ktrader"."products"."state" in ('draft', 'on_sale', 'retired'))
);
--> statement-breakpoint
ALTER TABLE "ktrader"."products" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."profit_groups" (
	"account_id" text NOT NULL,
	"contract_type_id" text NOT NULL,
	"high_water" bigint NOT NULL,
	"total" bigint NOT NULL,
	CONSTRAINT "profit_groups_account_id_contract_type_id_pk" PRIMARY KEY("account_id","contract_type_id"),
	CONSTRAINT "profit_groups_high_water" CHECK ("ktrader"."profit_groups"."high_water" >= 0 and "ktrader"."profit_groups"."high_water" >= "ktrader"."profit_groups"."total")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."profit_groups" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."profit_statements" (
	"account_id" text NOT NULL,
	"id" text NOT NULL,
	"contract_type_id" text NOT NULL,
	"month" text NOT NULL,
	"net_profit" bigint NOT NULL,
	"billable" bigint NOT NULL,
	"fee_cents" bigint NOT NULL,
	"state" text NOT NULL,
	"provider_invoice_id" text,
	CONSTRAINT "profit_statements_account_id_id_pk" PRIMARY KEY("account_id","id"),
	CONSTRAINT "profit_statements_month" UNIQUE("account_id","contract_type_id","month"),
	CONSTRAINT "profit_statements_state" CHECK ("ktrader"."profit_statements"."state" in ('draft', 'in_review', 'final', 'charged')),
	CONSTRAINT "profit_statements_month_word" CHECK ("ktrader"."profit_statements"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "profit_statements_amounts" CHECK ("ktrader"."profit_statements"."billable" >= 0 and "ktrader"."profit_statements"."fee_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ktrader"."profit_statements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."signal_results" (
	"signal_id" text PRIMARY KEY NOT NULL,
	"result" text NOT NULL,
	"profit" bigint NOT NULL,
	"settled_ts" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ktrader"."signal_results" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."signals" (
	"id" text PRIMARY KEY NOT NULL,
	"contract_type_id" text NOT NULL,
	"strategy_id" text NOT NULL,
	"strategy_version" integer NOT NULL,
	"strategy_checksum" text NOT NULL,
	"ticker" text NOT NULL,
	"event_ticker" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"expires_ts" timestamp with time zone NOT NULL,
	"side" text NOT NULL,
	"odds" double precision NOT NULL,
	"price" integer NOT NULL,
	"max_price" integer NOT NULL,
	"edge" double precision NOT NULL,
	"capacity" bigint NOT NULL,
	"model_version" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ktrader"."signals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."source_rights" (
	"source" text NOT NULL,
	"use" text NOT NULL,
	"until_ts" timestamp with time zone,
	"evidence" text NOT NULL,
	CONSTRAINT "source_rights_source_use_pk" PRIMARY KEY("source","use"),
	CONSTRAINT "source_rights_use" CHECK ("ktrader"."source_rights"."use" in ('internal', 'derived', 'display')),
	CONSTRAINT "source_rights_evidence" CHECK ("ktrader"."source_rights"."evidence" <> '')
);
--> statement-breakpoint
ALTER TABLE "ktrader"."source_rights" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."statement_adjustments" (
	"account_id" text NOT NULL,
	"id" text NOT NULL,
	"statement_id" text NOT NULL,
	"price_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "statement_adjustments_account_id_id_pk" PRIMARY KEY("account_id","id")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."statement_adjustments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."statement_parts" (
	"account_id" text NOT NULL,
	"statement_id" text NOT NULL,
	"price_id" text NOT NULL,
	"net_profit" bigint NOT NULL,
	"share_bps" integer NOT NULL,
	CONSTRAINT "statement_parts_account_id_statement_id_price_id_pk" PRIMARY KEY("account_id","statement_id","price_id"),
	CONSTRAINT "statement_parts_share" CHECK ("ktrader"."statement_parts"."share_bps" between 0 and 10000)
);
--> statement-breakpoint
ALTER TABLE "ktrader"."statement_parts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."statement_trades" (
	"account_id" text NOT NULL,
	"id" text NOT NULL,
	"statement_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"price_id" text NOT NULL,
	"ticker" text NOT NULL,
	"closed_ts" timestamp with time zone NOT NULL,
	"profit" bigint NOT NULL,
	"fees" bigint NOT NULL,
	CONSTRAINT "statement_trades_account_id_id_pk" PRIMARY KEY("account_id","id")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."statement_trades" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."subscription_items" (
	"account_id" text NOT NULL,
	"subscription_id" text NOT NULL,
	"price_id" text NOT NULL,
	"provider_item_id" text,
	CONSTRAINT "subscription_items_account_id_subscription_id_price_id_pk" PRIMARY KEY("account_id","subscription_id","price_id")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."subscription_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."subscriptions" (
	"account_id" text NOT NULL,
	"id" text NOT NULL,
	"state" text NOT NULL,
	"provider_customer_id" text,
	"provider_subscription_id" text,
	"period_end_ts" timestamp with time zone,
	"created_ts" timestamp with time zone NOT NULL,
	"updated_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "subscriptions_account_id_id_pk" PRIMARY KEY("account_id","id"),
	CONSTRAINT "subscriptions_provider_subscription_id_unique" UNIQUE("provider_subscription_id"),
	CONSTRAINT "subscriptions_state" CHECK ("ktrader"."subscriptions"."state" in ('trialing', 'active', 'past_due', 'paused', 'ended'))
);
--> statement-breakpoint
ALTER TABLE "ktrader"."subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."trading_connections" (
	"account_id" text NOT NULL,
	"id" text NOT NULL,
	"exchange" text NOT NULL,
	"subaccount" integer,
	"encrypted_key" text,
	"key_name" text NOT NULL,
	"scopes" text[] NOT NULL,
	"checked_ts" timestamp with time zone,
	"state" text NOT NULL,
	CONSTRAINT "trading_connections_account_id_id_pk" PRIMARY KEY("account_id","id"),
	CONSTRAINT "trading_connections_exchange" CHECK ("ktrader"."trading_connections"."exchange" in ('kalshi', 'kalshi_demo')),
	CONSTRAINT "trading_connections_state" CHECK ("ktrader"."trading_connections"."state" in ('active', 'failing', 'revoked')),
	CONSTRAINT "trading_connections_key" CHECK (("ktrader"."trading_connections"."state" = 'revoked') = ("ktrader"."trading_connections"."encrypted_key" is null))
);
--> statement-breakpoint
ALTER TABLE "ktrader"."trading_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."alerts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_equity" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."saved_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."trials" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."users" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."alerts" ADD COLUMN "account_id" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" ADD COLUMN "account_id" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_equity" ADD COLUMN "account_id" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_equity" ADD COLUMN "bot_id" text;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD COLUMN "account_id" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD COLUMN "bot_id" text;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD COLUMN "account_id" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD COLUMN "bot_id" text;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ADD COLUMN "account_id" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ADD COLUMN "bot_id" text;--> statement-breakpoint
ALTER TABLE "ktrader"."saved_rules" ADD COLUMN "account_id" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."settings" ADD COLUMN "account_id" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."trials" ADD COLUMN "account_id" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
-- Written by hand: the one customer there is. Every row from before belongs to this account.
INSERT INTO "ktrader"."accounts" ("id", "name", "state", "created_ts") VALUES ('owner', 'Owner', 'active', now());--> statement-breakpoint
INSERT INTO "ktrader"."users" ("id", "role") VALUES ('owner', 'owner') ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "ktrader"."members" ("account_id", "user_id", "role") VALUES ('owner', 'owner', 'owner');--> statement-breakpoint
-- From here on it is as drizzle-kit wrote it again.
ALTER TABLE "ktrader"."access_grants" ADD CONSTRAINT "access_grants_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."audit_log" ADD CONSTRAINT "audit_log_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_control" ADD CONSTRAINT "bot_control_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_control" ADD CONSTRAINT "bot_control_account_id_bot_id_bots_account_id_id_fk" FOREIGN KEY ("account_id","bot_id") REFERENCES "ktrader"."bots"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_signal_log" ADD CONSTRAINT "bot_signal_log_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_signal_log" ADD CONSTRAINT "bot_signal_log_account_id_bot_id_bots_account_id_id_fk" FOREIGN KEY ("account_id","bot_id") REFERENCES "ktrader"."bots"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_state" ADD CONSTRAINT "bot_state_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_state" ADD CONSTRAINT "bot_state_account_id_bot_id_bots_account_id_id_fk" FOREIGN KEY ("account_id","bot_id") REFERENCES "ktrader"."bots"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_status" ADD CONSTRAINT "bot_status_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_status" ADD CONSTRAINT "bot_status_account_id_bot_id_bots_account_id_id_fk" FOREIGN KEY ("account_id","bot_id") REFERENCES "ktrader"."bots"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bots" ADD CONSTRAINT "bots_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bots" ADD CONSTRAINT "bots_account_id_connection_id_trading_connections_account_id_id_fk" FOREIGN KEY ("account_id","connection_id") REFERENCES "ktrader"."trading_connections"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."consents" ADD CONSTRAINT "consents_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."consents" ADD CONSTRAINT "consents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."members" ADD CONSTRAINT "members_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."members" ADD CONSTRAINT "members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."prices" ADD CONSTRAINT "prices_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "ktrader"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."product_grants" ADD CONSTRAINT "product_grants_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "ktrader"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."profit_groups" ADD CONSTRAINT "profit_groups_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."profit_statements" ADD CONSTRAINT "profit_statements_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."profit_statements" ADD CONSTRAINT "profit_statements_account_id_contract_type_id_profit_groups_account_id_contract_type_id_fk" FOREIGN KEY ("account_id","contract_type_id") REFERENCES "ktrader"."profit_groups"("account_id","contract_type_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."signal_results" ADD CONSTRAINT "signal_results_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "ktrader"."signals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."statement_adjustments" ADD CONSTRAINT "statement_adjustments_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."statement_adjustments" ADD CONSTRAINT "statement_adjustments_price_id_prices_id_fk" FOREIGN KEY ("price_id") REFERENCES "ktrader"."prices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."statement_adjustments" ADD CONSTRAINT "statement_adjustments_account_id_statement_id_profit_statements_account_id_id_fk" FOREIGN KEY ("account_id","statement_id") REFERENCES "ktrader"."profit_statements"("account_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."statement_parts" ADD CONSTRAINT "statement_parts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."statement_parts" ADD CONSTRAINT "statement_parts_price_id_prices_id_fk" FOREIGN KEY ("price_id") REFERENCES "ktrader"."prices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."statement_parts" ADD CONSTRAINT "statement_parts_account_id_statement_id_profit_statements_account_id_id_fk" FOREIGN KEY ("account_id","statement_id") REFERENCES "ktrader"."profit_statements"("account_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."statement_trades" ADD CONSTRAINT "statement_trades_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."statement_trades" ADD CONSTRAINT "statement_trades_price_id_prices_id_fk" FOREIGN KEY ("price_id") REFERENCES "ktrader"."prices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."statement_trades" ADD CONSTRAINT "statement_trades_account_id_statement_id_profit_statements_account_id_id_fk" FOREIGN KEY ("account_id","statement_id") REFERENCES "ktrader"."profit_statements"("account_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."statement_trades" ADD CONSTRAINT "statement_trades_account_id_bot_id_bots_account_id_id_fk" FOREIGN KEY ("account_id","bot_id") REFERENCES "ktrader"."bots"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."subscription_items" ADD CONSTRAINT "subscription_items_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."subscription_items" ADD CONSTRAINT "subscription_items_price_id_prices_id_fk" FOREIGN KEY ("price_id") REFERENCES "ktrader"."prices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."subscription_items" ADD CONSTRAINT "subscription_items_account_id_subscription_id_subscriptions_account_id_id_fk" FOREIGN KEY ("account_id","subscription_id") REFERENCES "ktrader"."subscriptions"("account_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."subscriptions" ADD CONSTRAINT "subscriptions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."trading_connections" ADD CONSTRAINT "trading_connections_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_account" ON "ktrader"."audit_log" USING btree ("account_id","ts");--> statement-breakpoint
CREATE INDEX "audit_log_ts" ON "ktrader"."audit_log" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "members_user" ON "ktrader"."members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "prices_product" ON "ktrader"."prices" USING btree ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "product_grants_once" ON "ktrader"."product_grants" USING btree ("product_id","feature","contract_type_id",coalesce(strategy_id, ''));--> statement-breakpoint
CREATE INDEX "signals_contract_type" ON "ktrader"."signals" USING btree ("contract_type_id","ts");--> statement-breakpoint
CREATE INDEX "signals_strategy" ON "ktrader"."signals" USING btree ("strategy_id","ts");--> statement-breakpoint
CREATE INDEX "statement_adjustments_statement" ON "ktrader"."statement_adjustments" USING btree ("account_id","statement_id");--> statement-breakpoint
CREATE INDEX "statement_trades_statement" ON "ktrader"."statement_trades" USING btree ("account_id","statement_id");--> statement-breakpoint
ALTER TABLE "ktrader"."alerts" ADD CONSTRAINT "alerts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" ADD CONSTRAINT "api_credentials_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_equity" ADD CONSTRAINT "bot_equity_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_equity" ADD CONSTRAINT "bot_equity_account_id_bot_id_bots_account_id_id_fk" FOREIGN KEY ("account_id","bot_id") REFERENCES "ktrader"."bots"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD CONSTRAINT "bot_fills_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD CONSTRAINT "bot_fills_account_id_bot_id_bots_account_id_id_fk" FOREIGN KEY ("account_id","bot_id") REFERENCES "ktrader"."bots"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_account_id_bot_id_bots_account_id_id_fk" FOREIGN KEY ("account_id","bot_id") REFERENCES "ktrader"."bots"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ADD CONSTRAINT "bot_runs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ADD CONSTRAINT "bot_runs_account_id_bot_id_bots_account_id_id_fk" FOREIGN KEY ("account_id","bot_id") REFERENCES "ktrader"."bots"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."saved_rules" ADD CONSTRAINT "saved_rules_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."settings" ADD CONSTRAINT "settings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."trials" ADD CONSTRAINT "trials_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."alerts" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."alerts"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."alerts"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."alerts" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."api_credentials" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."api_credentials"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."api_credentials"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."api_credentials" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."bot_equity" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."bot_equity"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."bot_equity"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."bot_equity" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."bot_fills" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."bot_fills"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."bot_fills"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."bot_fills" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."bot_orders" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."bot_orders"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."bot_orders"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."bot_orders" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."bot_runs" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."bot_runs"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."bot_runs"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."bot_runs" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."saved_rules" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."saved_rules"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."saved_rules"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."saved_rules" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."settings" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."settings"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."settings"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."settings" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."trials" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."trials"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."trials"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."trials" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."users" AS PERMISSIVE FOR SELECT TO "ktrader_app" USING (exists (select 1 from ktrader.members m where m.user_id = "ktrader"."users"."id" and m.account_id = (select nullif(current_setting('app.account_id', true), ''))));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."users" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."accounts" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."accounts"."id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."accounts"."id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."accounts" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."access_grants" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."access_grants"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."access_grants"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."access_grants" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."audit_log" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."audit_log"."account_id" = (select nullif(current_setting('app.account_id', true), '')) and "ktrader"."audit_log"."actor" like 'user:%') WITH CHECK ("ktrader"."audit_log"."account_id" = (select nullif(current_setting('app.account_id', true), '')) and "ktrader"."audit_log"."actor" like 'user:%');--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."audit_log" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."billing_events" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."bot_control" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."bot_control"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."bot_control"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."bot_control" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."bot_signal_log" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."bot_signal_log"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."bot_signal_log"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."bot_signal_log" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."bot_state" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."bot_state"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."bot_state"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."bot_state" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."bot_status" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."bot_status"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."bot_status"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."bot_status" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."bots" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."bots"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."bots"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."bots" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."consents" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."consents"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."consents"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."consents" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."contract_type_state" AS PERMISSIVE FOR SELECT TO "ktrader_app" USING (true);--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."contract_type_state" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."launch_gates" AS PERMISSIVE FOR SELECT TO "ktrader_app" USING (true);--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."launch_gates" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."members" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."members"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."members"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."members" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."prices" AS PERMISSIVE FOR SELECT TO "ktrader_app" USING ("ktrader"."prices"."published_ts" is not null);--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."prices" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."product_grants" AS PERMISSIVE FOR SELECT TO "ktrader_app" USING (exists (select 1 from ktrader.products p where p.id = "ktrader"."product_grants"."product_id"));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."product_grants" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."products" AS PERMISSIVE FOR SELECT TO "ktrader_app" USING ("ktrader"."products"."state" <> 'draft');--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."products" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."profit_groups" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."profit_groups"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."profit_groups"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."profit_groups" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."profit_statements" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."profit_statements"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."profit_statements"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."profit_statements" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."signal_results" AS PERMISSIVE FOR SELECT TO "ktrader_app" USING (exists (select 1 from ktrader.signals s where s.id = "ktrader"."signal_results"."signal_id"));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."signal_results" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."signals" AS PERMISSIVE FOR SELECT TO "ktrader_app" USING (exists (select 1 from ktrader.access_grants g where g.account_id = (select nullif(current_setting('app.account_id', true), '')) and g.contract_type_id = "ktrader"."signals"."contract_type_id" and g.feature = 'signals' and g.from_ts <= now() and (g.until_ts is null or g.until_ts > now())) and exists (select 1 from ktrader.access_grants g where g.account_id = (select nullif(current_setting('app.account_id', true), '')) and g.contract_type_id = "ktrader"."signals"."contract_type_id" and g.strategy_id = "ktrader"."signals"."strategy_id" and g.from_ts <= now() and (g.until_ts is null or g.until_ts > now())));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."signals" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."source_rights" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."statement_adjustments" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."statement_adjustments"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."statement_adjustments"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."statement_adjustments" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."statement_parts" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."statement_parts"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."statement_parts"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."statement_parts" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."statement_trades" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."statement_trades"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."statement_trades"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."statement_trades" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."subscription_items" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."subscription_items"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."subscription_items"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."subscription_items" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."subscriptions" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."subscriptions"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."subscriptions"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."subscriptions" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."trading_connections" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."trading_connections"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."trading_connections"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."trading_connections" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);`,
  },
  {
    tag: "0007_platform_guards",
    when: 1798517806699,
    sql: `-- What may never change, and what each role may do.

-- Rows that are only ever added to.
CREATE FUNCTION "ktrader"."refuse_change"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	RAISE EXCEPTION 'ktrader.% is only ever added to', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."signals" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."signals" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."consents" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."consents" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."audit_log" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."audit_log" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."bot_signal_log" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."bot_signal_log" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint

-- A published price can be taken off sale, once. Nothing else about it changes.
CREATE FUNCTION "ktrader"."guard_price"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	IF OLD.published_ts IS NOT NULL THEN
		IF TG_OP = 'DELETE'
			OR to_jsonb(NEW) - 'retired_ts' IS DISTINCT FROM to_jsonb(OLD) - 'retired_ts'
			OR (OLD.retired_ts IS NOT NULL AND NEW.retired_ts IS DISTINCT FROM OLD.retired_ts)
		THEN
			RAISE EXCEPTION 'price % is published and cannot change', OLD.id USING ERRCODE = 'restrict_violation';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "published_is_final" BEFORE UPDATE OR DELETE ON "ktrader"."prices" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_price"();
--> statement-breakpoint

-- A final statement gets its invoice and is then charged. Nothing else about it changes.
CREATE FUNCTION "ktrader"."guard_statement"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	IF OLD.state IN ('final', 'charged') THEN
		IF TG_OP = 'DELETE'
			OR to_jsonb(NEW) - 'state' - 'provider_invoice_id' IS DISTINCT FROM to_jsonb(OLD) - 'state' - 'provider_invoice_id'
			OR (NEW.state <> OLD.state AND NOT (OLD.state = 'final' AND NEW.state = 'charged'))
			OR (OLD.provider_invoice_id IS NOT NULL AND NEW.provider_invoice_id IS DISTINCT FROM OLD.provider_invoice_id)
		THEN
			RAISE EXCEPTION 'statement % is final and cannot change', OLD.id USING ERRCODE = 'restrict_violation';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "final_is_final" BEFORE UPDATE OR DELETE ON "ktrader"."profit_statements" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_statement"();
--> statement-breakpoint

-- The same for what a final statement is made of. The lock on the statement
-- makes a row that is being added wait for one that is being made final.
CREATE FUNCTION "ktrader"."guard_statement_row"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
	statement_state text;
BEGIN
	IF TG_OP <> 'INSERT' THEN
		SELECT s.state INTO statement_state FROM ktrader.profit_statements s
		WHERE s.account_id = OLD.account_id AND s.id = OLD.statement_id FOR SHARE;
		IF statement_state IN ('final', 'charged') THEN
			RAISE EXCEPTION 'statement % is final and cannot change', OLD.statement_id USING ERRCODE = 'restrict_violation';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	SELECT s.state INTO statement_state FROM ktrader.profit_statements s
	WHERE s.account_id = NEW.account_id AND s.id = NEW.statement_id FOR SHARE;
	IF statement_state IN ('final', 'charged') THEN
		RAISE EXCEPTION 'statement % is final and cannot change', NEW.statement_id USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "final_is_final" BEFORE INSERT OR UPDATE OR DELETE ON "ktrader"."statement_parts" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_statement_row"();
--> statement-breakpoint
CREATE TRIGGER "final_is_final" BEFORE INSERT OR UPDATE OR DELETE ON "ktrader"."statement_trades" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_statement_row"();
--> statement-breakpoint
CREATE TRIGGER "final_is_final" BEFORE INSERT OR UPDATE OR DELETE ON "ktrader"."statement_adjustments" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_statement_row"();
--> statement-breakpoint

-- What a customer's work may do. The policies say with which rows.
GRANT SELECT, INSERT, UPDATE, DELETE ON
	"ktrader"."settings", "ktrader"."saved_rules"
TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON
	"ktrader"."bot_runs", "ktrader"."bot_orders", "ktrader"."api_credentials",
	"ktrader"."bots", "ktrader"."bot_state", "ktrader"."bot_status", "ktrader"."bot_control"
TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT, INSERT ON
	"ktrader"."trials", "ktrader"."bot_fills", "ktrader"."bot_equity", "ktrader"."alerts",
	"ktrader"."consents", "ktrader"."audit_log", "ktrader"."bot_signal_log"
TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT ON
	"ktrader"."accounts", "ktrader"."members", "ktrader"."users",
	"ktrader"."products", "ktrader"."product_grants", "ktrader"."prices",
	"ktrader"."subscriptions", "ktrader"."subscription_items", "ktrader"."access_grants",
	"ktrader"."contract_type_state",
	"ktrader"."signals", "ktrader"."signal_results",
	"ktrader"."profit_groups", "ktrader"."profit_statements", "ktrader"."statement_parts",
	"ktrader"."statement_trades", "ktrader"."statement_adjustments"
TO "ktrader_app";
--> statement-breakpoint
GRANT UPDATE ("name") ON "ktrader"."accounts" TO "ktrader_app";
--> statement-breakpoint
-- Not who opened it, nor which document says so.
GRANT SELECT ("gate", "open") ON "ktrader"."launch_gates" TO "ktrader_app";
--> statement-breakpoint
-- An encrypted key goes in and does not come out again.
GRANT INSERT, UPDATE ON "ktrader"."trading_connections" TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT ("account_id", "id", "exchange", "subaccount", "key_name", "scopes", "checked_ts", "state") ON "ktrader"."trading_connections" TO "ktrader_app";
--> statement-breakpoint

-- What an operator may do.
GRANT SELECT, INSERT, UPDATE, DELETE ON
	"ktrader"."settings", "ktrader"."saved_rules", "ktrader"."trials", "ktrader"."alerts", "ktrader"."api_credentials",
	"ktrader"."bot_runs",
	"ktrader"."accounts", "ktrader"."users", "ktrader"."members",
	"ktrader"."products", "ktrader"."product_grants", "ktrader"."prices",
	"ktrader"."subscriptions", "ktrader"."subscription_items", "ktrader"."access_grants", "ktrader"."billing_events",
	"ktrader"."source_rights", "ktrader"."launch_gates", "ktrader"."contract_type_state",
	"ktrader"."trading_connections", "ktrader"."bots", "ktrader"."bot_state", "ktrader"."bot_status", "ktrader"."bot_control",
	"ktrader"."profit_groups", "ktrader"."profit_statements", "ktrader"."statement_parts",
	"ktrader"."statement_trades", "ktrader"."statement_adjustments"
TO "ktrader_operator";
--> statement-breakpoint
-- What was traded stays, and so does its run: a run that has any of these cannot go.
GRANT SELECT, INSERT, UPDATE ON
	"ktrader"."bot_orders", "ktrader"."bot_fills", "ktrader"."bot_equity"
TO "ktrader_operator";
--> statement-breakpoint
GRANT SELECT, INSERT ON
	"ktrader"."consents", "ktrader"."audit_log", "ktrader"."bot_signal_log",
	"ktrader"."signals", "ktrader"."signal_results"
TO "ktrader_operator";
--> statement-breakpoint

-- The owner of a table is not bound by its policies unless they are forced.
-- (A superuser and a login with BYPASSRLS never are.)
DO $$
DECLARE
	name text;
BEGIN
	FOR name IN
		SELECT c.table_name
		FROM information_schema.columns c
		JOIN information_schema.tables t USING (table_schema, table_name)
		WHERE c.table_schema = 'ktrader' AND t.table_type = 'BASE TABLE'
			AND (c.column_name = 'account_id' OR (c.table_name IN ('accounts', 'users') AND c.column_name = 'id'))
	LOOP
		EXECUTE format('ALTER TABLE ktrader.%I FORCE ROW LEVEL SECURITY', name);
	END LOOP;
END $$;
--> statement-breakpoint

-- What a login may do without taking a role. The app signs in as the owner of the
-- tables or as ktrader_runtime. The owner is whoever runs this, and ktrader_migrator
-- once scripts/logins.sql has run. So all of them are named. Never PUBLIC: that would
-- be the role for customers too.
--
-- The version from before there were accounts knows one account, named owner, and one
-- person of the same name. That is what is left to it in the tables it has, until the
-- app takes a role for this work too.
DO $$
DECLARE
	name text;
	logins text := (
		SELECT string_agg(DISTINCT quote_ident(login), ', ')
		FROM unnest(ARRAY[current_user::text, 'ktrader_migrator', 'ktrader_runtime']) AS login
	);
BEGIN
	FOREACH name IN ARRAY ARRAY[
		'settings', 'saved_rules', 'trials', 'alerts', 'api_credentials',
		'bot_runs', 'bot_orders', 'bot_fills', 'bot_equity'
	] LOOP
		EXECUTE format('CREATE POLICY "before_accounts" ON ktrader.%I TO %s USING (account_id = ''owner'') WITH CHECK (account_id = ''owner'')', name, logins);
	END LOOP;
	EXECUTE format('CREATE POLICY "before_accounts" ON ktrader.users TO %s USING (id = ''owner'') WITH CHECK (id = ''owner'')', logins);
END $$;
--> statement-breakpoint
-- Signals belong to nobody. The engine writes them down like the journal.
CREATE POLICY "engine" ON "ktrader"."signals" TO "ktrader_runtime" USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "engine" ON "ktrader"."signal_results" TO "ktrader_runtime" USING (true) WITH CHECK (true);
--> statement-breakpoint
-- The same as scripts/logins.sql gives it, for when that file has not run yet.
GRANT SELECT, INSERT, UPDATE, DELETE ON
	"ktrader"."settings", "ktrader"."saved_rules", "ktrader"."trials", "ktrader"."alerts", "ktrader"."api_credentials",
	"ktrader"."bot_runs", "ktrader"."bot_orders", "ktrader"."bot_fills", "ktrader"."bot_equity", "ktrader"."users",
	"ktrader"."signals", "ktrader"."signal_results"
TO "ktrader_runtime";
`,
  },
  {
    tag: "0008_limit_changes",
    when: 1798527749089,
    sql: `ALTER TABLE "ktrader"."bot_runs" ADD COLUMN "limit_changes" jsonb DEFAULT '[]'::jsonb NOT NULL;`,
  },
  {
    tag: "0009_predictions_no_model",
    when: 1798604814262,
    sql: `-- A market of a coin that the price model has no numbers for waits for a reason of
-- its own, 'no_model'. The journal takes that word from now on.
--
-- NOT VALID: only new rows are looked at here, so the table is locked for a moment
-- and not for as long as it takes to read it. 0010 looks at the old rows. Each of
-- them passed the rule that this one replaces.
ALTER TABLE "ktrader"."predictions" DROP CONSTRAINT "predictions_verdict";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_verdict" CHECK ("ktrader"."predictions"."verdict" in ('trade', 'fair_price', 'unproven', 'no_quote', 'wide_spread', 'stale_data', 'no_model', 'just_opened', 'closing', 'news_window', 'no_room')) NOT VALID;
`,
  },
  {
    tag: "0010_validate_predictions_no_model",
    when: 1798604828738,
    sql: `-- Reads the old rows once, without holding up the app.
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_verdict";
`,
  },
  {
    tag: "0011_market_payouts",
    when: 1798606329684,
    sql: `-- What a contract paid on a market that Kalshi settled at a value between yes and no.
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
`,
  },
  {
    tag: "0012_deleted_runs",
    when: 1798644645599,
    sql: `CREATE TABLE "ktrader"."deleted_runs" (
	"user_id" text NOT NULL,
	"account_id" text DEFAULT 'owner' NOT NULL,
	"run_id" text NOT NULL,
	"started_ts" timestamp with time zone NOT NULL,
	"ended_ts" timestamp with time zone,
	"deleted_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "deleted_runs_user_id_run_id_pk" PRIMARY KEY("user_id","run_id")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."deleted_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."deleted_runs" ADD CONSTRAINT "deleted_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."deleted_runs" ADD CONSTRAINT "deleted_runs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."deleted_runs" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."deleted_runs"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."deleted_runs"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."deleted_runs" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
ALTER TABLE "ktrader"."deleted_runs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- A run on paper goes whole or not at all. The row in deleted_runs is the delete: it takes
-- the run with all of its rows, in one step. Nothing of a run with real money ever goes.
CREATE FUNCTION "ktrader"."begin_run_delete"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
	run record;
BEGIN
	-- Waits for a bot that is writing rows of this run, and makes the next one wait.
	PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id || ' ' || NEW.run_id, 0));
	SELECT r.mode, r.account_id, r.started_ts, r.ended_ts INTO run FROM ktrader.bot_runs r
	WHERE r.user_id = NEW.user_id AND r.id = NEW.run_id FOR UPDATE;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'there is no run %', NEW.run_id USING ERRCODE = 'restrict_violation';
	END IF;
	IF run.mode <> 'paper' THEN
		RAISE EXCEPTION 'run % is not on paper and cannot be deleted', NEW.run_id USING ERRCODE = 'restrict_violation';
	END IF;
	NEW.account_id := run.account_id;
	NEW.started_ts := run.started_ts;
	NEW.ended_ts := run.ended_ts;
	NEW.deleted_ts := now();
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "begins" BEFORE INSERT ON "ktrader"."deleted_runs" FOR EACH ROW EXECUTE FUNCTION "ktrader"."begin_run_delete"();
--> statement-breakpoint
CREATE FUNCTION "ktrader"."finish_run_delete"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	DELETE FROM ktrader.bot_equity WHERE user_id = NEW.user_id AND run_id = NEW.run_id;
	DELETE FROM ktrader.bot_fills WHERE user_id = NEW.user_id AND run_id = NEW.run_id;
	DELETE FROM ktrader.bot_orders WHERE user_id = NEW.user_id AND run_id = NEW.run_id;
	DELETE FROM ktrader.bot_runs WHERE user_id = NEW.user_id AND id = NEW.run_id;
	RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER "takes_the_run" AFTER INSERT ON "ktrader"."deleted_runs" FOR EACH ROW EXECUTE FUNCTION "ktrader"."finish_run_delete"();
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."deleted_runs" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."deleted_runs" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint

-- A bot can still hold rows of a run that was deleted, and it sends them until they are
-- taken. They are taken and dropped, so that the run does not come back and the bot goes on.
CREATE FUNCTION "ktrader"."drop_rows_of_deleted_run"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
	run text;
BEGIN
	IF TG_TABLE_NAME = 'bot_runs' THEN
		run := NEW.id;
	ELSE
		run := NEW.run_id;
	END IF;
	PERFORM pg_advisory_xact_lock_shared(hashtextextended(NEW.user_id || ' ' || run, 0));
	IF EXISTS (SELECT FROM ktrader.deleted_runs d WHERE d.user_id = NEW.user_id AND d.run_id = run) THEN
		RETURN NULL;
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "deleted_stays_deleted" BEFORE INSERT ON "ktrader"."bot_runs" FOR EACH ROW EXECUTE FUNCTION "ktrader"."drop_rows_of_deleted_run"();
--> statement-breakpoint
CREATE TRIGGER "deleted_stays_deleted" BEFORE INSERT ON "ktrader"."bot_orders" FOR EACH ROW EXECUTE FUNCTION "ktrader"."drop_rows_of_deleted_run"();
--> statement-breakpoint
CREATE TRIGGER "deleted_stays_deleted" BEFORE INSERT ON "ktrader"."bot_fills" FOR EACH ROW EXECUTE FUNCTION "ktrader"."drop_rows_of_deleted_run"();
--> statement-breakpoint
CREATE TRIGGER "deleted_stays_deleted" BEFORE INSERT ON "ktrader"."bot_equity" FOR EACH ROW EXECUTE FUNCTION "ktrader"."drop_rows_of_deleted_run"();
--> statement-breakpoint

-- No row of a run can be taken out by itself.
CREATE FUNCTION "ktrader"."refuse_part_of_run"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
	run text;
BEGIN
	IF TG_TABLE_NAME = 'bot_runs' THEN
		run := OLD.id;
	ELSE
		run := OLD.run_id;
	END IF;
	IF NOT EXISTS (SELECT FROM ktrader.deleted_runs d WHERE d.user_id = OLD.user_id AND d.run_id = run) THEN
		RAISE EXCEPTION 'run % can only be deleted whole, by a row in ktrader.deleted_runs', run USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER "whole_or_not" BEFORE DELETE ON "ktrader"."bot_runs" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_part_of_run"();
--> statement-breakpoint
CREATE TRIGGER "whole_or_not" BEFORE DELETE ON "ktrader"."bot_orders" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_part_of_run"();
--> statement-breakpoint
CREATE TRIGGER "whole_or_not" BEFORE DELETE ON "ktrader"."bot_fills" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_part_of_run"();
--> statement-breakpoint
CREATE TRIGGER "whole_or_not" BEFORE DELETE ON "ktrader"."bot_equity" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_part_of_run"();
--> statement-breakpoint

CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."bot_runs" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."bot_orders" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."bot_fills" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."bot_equity" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint

-- A fill and a point of the profit never change: the bot only ever adds them. Writing the
-- same again is no change, and an older version may do that.
CREATE TRIGGER "never_changed" BEFORE UPDATE ON "ktrader"."bot_fills" FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_changed" BEFORE UPDATE ON "ktrader"."bot_equity" FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
-- The bot moves its orders and the sums of a run on while they last. Whose money a run
-- traded stays, or a run with real money could be turned into one that can be deleted.
CREATE FUNCTION "ktrader"."keep_run_mode"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	IF NEW.mode <> OLD.mode OR NEW.id <> OLD.id THEN
		RAISE EXCEPTION 'run % keeps its id and its kind of money', OLD.id USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "keeps_its_mode" BEFORE UPDATE ON "ktrader"."bot_runs" FOR EACH ROW EXECUTE FUNCTION "ktrader"."keep_run_mode"();
--> statement-breakpoint

-- The triggers do their work with the rights of whoever writes. A customer's role may
-- delete rows of its own account, and "whole_or_not" says when.
GRANT SELECT, INSERT ON "ktrader"."deleted_runs" TO "ktrader_app";
--> statement-breakpoint
GRANT DELETE ON "ktrader"."bot_runs", "ktrader"."bot_orders", "ktrader"."bot_fills", "ktrader"."bot_equity" TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT ON "ktrader"."deleted_runs" TO "ktrader_operator";
--> statement-breakpoint
GRANT SELECT, INSERT ON "ktrader"."deleted_runs" TO "ktrader_runtime";
--> statement-breakpoint
-- As 0007 has it for every table from before the app took a role for the owner's work.
DO $$
DECLARE
	logins text := (
		SELECT string_agg(DISTINCT quote_ident(login), ', ')
		FROM unnest(ARRAY[current_user::text, 'ktrader_migrator', 'ktrader_runtime']) AS login
	);
BEGIN
	EXECUTE format('CREATE POLICY "before_accounts" ON ktrader.deleted_runs TO %s USING (account_id = ''owner'') WITH CHECK (account_id = ''owner'')', logins);
END $$;
`,
  },
  {
    tag: "0013_packed_days",
    when: 1798668021003,
    sql: `-- The old days of the journal that left the database for files (src/journal-packed.ts). A day
-- is written here in the transaction that removes its rows. No row belongs to an account.
CREATE TABLE "ktrader"."packed_days" (
	"day" timestamp with time zone PRIMARY KEY NOT NULL
);
--> statement-breakpoint
GRANT SELECT, INSERT ON "ktrader"."packed_days" TO "ktrader_runtime";
--> statement-breakpoint
-- To let new rows use the space of the removed ones: \`freeSpace\`. Before Postgres 17 only
-- the owner of a table could do it.
DO $$ BEGIN
	IF current_setting('server_version_num')::int >= 170000 THEN
		GRANT MAINTAIN ON "ktrader"."predictions", "ktrader"."tier_results", "ktrader"."whale_orders" TO "ktrader_runtime";
	END IF;
END $$;
`,
  },
  {
    tag: "0014_delete_ended_exchange_runs",
    when: 1798744108486,
    sql: `-- The owner's decision of 31 December 2026 ("Run data" in AGENTS.md): a run on an exchange, with
-- real money or on the demo exchange, can be deleted whole as well, once it has ended. Kalshi keeps
-- its own record of every order. One that has no end yet stays: it may still be trading.
-- 0012 refused every run that was not on paper. Everything else of 0012 stays as it is: a run goes
-- whole or not at all, by a row in deleted_runs, and what was deleted stays deleted.
CREATE OR REPLACE FUNCTION "ktrader"."begin_run_delete"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
	run record;
BEGIN
	-- Waits for a bot that is writing rows of this run, and makes the next one wait.
	PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id || ' ' || NEW.run_id, 0));
	SELECT r.mode, r.account_id, r.started_ts, r.ended_ts INTO run FROM ktrader.bot_runs r
	WHERE r.user_id = NEW.user_id AND r.id = NEW.run_id FOR UPDATE;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'there is no run %', NEW.run_id USING ERRCODE = 'restrict_violation';
	END IF;
	IF run.mode <> 'paper' AND run.ended_ts IS NULL THEN
		RAISE EXCEPTION 'run % is on an exchange and has not ended, so it cannot be deleted yet', NEW.run_id USING ERRCODE = 'restrict_violation';
	END IF;
	NEW.account_id := run.account_id;
	NEW.started_ts := run.started_ts;
	NEW.ended_ts := run.ended_ts;
	NEW.deleted_ts := now();
	RETURN NEW;
END $$;
`,
  },
  {
    tag: "0015_experiments",
    when: 1798758952341,
    sql: `-- The experiment registry: one row is one research experiment, so that nothing is tested
-- twice (src/experiments.ts). The app runs without this table: CAN_WAIT in src/client.ts.
CREATE TABLE "ktrader"."experiments" (
	"user_id" text NOT NULL,
	"account_id" text DEFAULT 'owner' NOT NULL,
	"id" text NOT NULL,
	"title" text NOT NULL,
	"question" text NOT NULL,
	"hypothesis" text NOT NULL,
	"subject" text NOT NULL,
	"variation" jsonb NOT NULL,
	"data" jsonb NOT NULL,
	"fingerprint" text NOT NULL,
	"status" text NOT NULL,
	"verdict" text,
	"result" text,
	"luck" text,
	"links" jsonb NOT NULL,
	"created_ts" timestamp with time zone NOT NULL,
	"updated_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "experiments_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "experiments_status" CHECK ("ktrader"."experiments"."status" in ('planned', 'running', 'done', 'abandoned')),
	CONSTRAINT "experiments_verdict" CHECK ("ktrader"."experiments"."verdict" in ('passes', 'fails', 'unclear')),
	CONSTRAINT "experiments_id" CHECK ("ktrader"."experiments"."id" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "experiments_subject" CHECK ("ktrader"."experiments"."subject" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "experiments_done" CHECK ("ktrader"."experiments"."status" <> 'done' or ("ktrader"."experiments"."verdict" is not null and "ktrader"."experiments"."result" is not null))
);
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD CONSTRAINT "experiments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD CONSTRAINT "experiments_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "experiments_one_fingerprint" ON "ktrader"."experiments" USING btree ("user_id","fingerprint");--> statement-breakpoint
CREATE INDEX "experiments_subject" ON "ktrader"."experiments" USING btree ("user_id","subject");--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."experiments" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."experiments"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."experiments"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."experiments" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- A row is added and changed, and never removed: what was tested stays known.
GRANT SELECT, INSERT, UPDATE ON "ktrader"."experiments" TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "ktrader"."experiments" TO "ktrader_operator";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "ktrader"."experiments" TO "ktrader_runtime";
--> statement-breakpoint
-- As 0007 has it for every table from before the app took a role for the owner's work.
DO $$
DECLARE
	logins text := (
		SELECT string_agg(DISTINCT quote_ident(login), ', ')
		FROM unnest(ARRAY[current_user::text, 'ktrader_migrator', 'ktrader_runtime']) AS login
	);
BEGIN
	EXECUTE format('CREATE POLICY "before_accounts" ON ktrader.experiments TO %s USING (account_id = ''owner'') WITH CHECK (account_id = ''owner'')', logins);
END $$;
`,
  },
  {
    tag: "0016_experiment_origin",
    when: 1798772483186,
    sql: `-- What the registry keeps of an experiment since 1 January 2027: its growth and what followed
-- (src/experiments.ts), the way in that registered it, where one of the old record stood
-- (src/experiments-import.ts), and who asked for it again. Only new columns without a value, so
-- the version before goes on with the table. The app runs without them: CAN_WAIT in src/client.ts.
ALTER TABLE "ktrader"."experiments" ADD COLUMN "percent_a_day" double precision;--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "followed" jsonb;--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "registered_by" text;--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "imported" jsonb;--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "repeats" jsonb;`,
  },
  {
    tag: "0017_lab_store",
    when: 1798788697842,
    sql: `-- The Lab's store (src/schema-lab.ts): the plan, the readings and the steps of an experiment,
-- and strategies with their versions. It only adds. The app runs without it: CAN_WAIT in
-- src/client.ts. The fingerprint of an experiment is as it was, so no row gets another one.
CREATE TABLE "ktrader"."experiment_readings" (
	"user_id" text NOT NULL,
	"account_id" text DEFAULT 'owner' NOT NULL,
	"experiment_id" text NOT NULL,
	"n" integer NOT NULL,
	"kind" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"added_ts" timestamp with time zone DEFAULT now() NOT NULL,
	"data_from" date,
	"data_to" date,
	"metric" text NOT NULL,
	"unit" text NOT NULL,
	"value" double precision,
	"margin" double precision,
	"baseline_value" double precision,
	"sample_count" bigint,
	"sample_days" integer,
	"versions_tried" integer,
	"luck_share" double precision,
	"passed" boolean,
	"provenance" text NOT NULL,
	"program" text,
	"commit" text,
	"run_url" text,
	"output_sha256" text,
	"note" text,
	"by" text NOT NULL,
	"corrects" integer,
	CONSTRAINT "experiment_readings_pk" PRIMARY KEY("user_id","experiment_id","n"),
	CONSTRAINT "experiment_readings_n" CHECK ("ktrader"."experiment_readings"."n" >= 1),
	CONSTRAINT "experiment_readings_kind" CHECK ("ktrader"."experiment_readings"."kind" in ('learn', 'judge', 'repeat', 'live')),
	CONSTRAINT "experiment_readings_provenance" CHECK ("ktrader"."experiment_readings"."provenance" in ('lab', 'seen')),
	CONSTRAINT "experiment_readings_days" CHECK ("ktrader"."experiment_readings"."data_from" <= "ktrader"."experiment_readings"."data_to"),
	CONSTRAINT "experiment_readings_luck_share" CHECK ("ktrader"."experiment_readings"."luck_share" between 0 and 1)
);
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_readings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "ktrader"."experiment_steps" (
	"user_id" text NOT NULL,
	"account_id" text DEFAULT 'owner' NOT NULL,
	"experiment_id" text NOT NULL,
	"n" integer NOT NULL,
	"text" text NOT NULL,
	"not_before" date,
	"done_ts" timestamp with time zone,
	CONSTRAINT "experiment_steps_pk" PRIMARY KEY("user_id","experiment_id","n"),
	CONSTRAINT "experiment_steps_n" CHECK ("ktrader"."experiment_steps"."n" >= 1)
);
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_steps" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "ktrader"."strategies" (
	"account_id" text DEFAULT 'owner' NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"thesis" text NOT NULL,
	"payer" text,
	"contract_type_id" text NOT NULL,
	"origin_experiment_id" text,
	"created_ts" timestamp with time zone NOT NULL,
	"retired_ts" timestamp with time zone,
	"retired_why" text,
	CONSTRAINT "strategies_pk" PRIMARY KEY("account_id","id"),
	CONSTRAINT "strategies_id" CHECK ("ktrader"."strategies"."id" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "strategies_retired" CHECK (("ktrader"."strategies"."retired_ts" is null) = ("ktrader"."strategies"."retired_why" is null))
);
--> statement-breakpoint
ALTER TABLE "ktrader"."strategies" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "ktrader"."strategy_versions" (
	"account_id" text DEFAULT 'owner' NOT NULL,
	"id" text NOT NULL,
	"strategy_id" text NOT NULL,
	"n" integer NOT NULL,
	"schema_version" integer NOT NULL,
	"content_hash" text NOT NULL,
	"contract_type_id" text NOT NULL,
	"min_engine_version" integer NOT NULL,
	"published_ts" timestamp with time zone,
	"withdrawn_ts" timestamp with time zone,
	"body" jsonb NOT NULL,
	"name" text NOT NULL,
	"note" text NOT NULL,
	"parent_version_id" text,
	"by" text NOT NULL,
	CONSTRAINT "strategy_versions_pk" PRIMARY KEY("account_id","id"),
	CONSTRAINT "strategy_versions_n" CHECK ("ktrader"."strategy_versions"."n" >= 1),
	CONSTRAINT "strategy_versions_id" CHECK ("ktrader"."strategy_versions"."id" = "ktrader"."strategy_versions"."strategy_id" || '@' || "ktrader"."strategy_versions"."n"::text),
	CONSTRAINT "strategy_versions_content_hash" CHECK ("ktrader"."strategy_versions"."content_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "strategy_versions_body" CHECK (coalesce("ktrader"."strategy_versions"."body" -> 'schemaVersion' = to_jsonb("ktrader"."strategy_versions"."schema_version") and "ktrader"."strategy_versions"."body" ->> 'contractTypeId' = "ktrader"."strategy_versions"."contract_type_id" and "ktrader"."strategy_versions"."body" -> 'size' is null, false)),
	CONSTRAINT "strategy_versions_withdrawn" CHECK ("ktrader"."strategy_versions"."withdrawn_ts" is null or "ktrader"."strategy_versions"."published_ts" is not null)
);
--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "ktrader"."experiment_strategies" (
	"user_id" text NOT NULL,
	"account_id" text DEFAULT 'owner' NOT NULL,
	"experiment_id" text NOT NULL,
	"version_id" text NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "experiment_strategies_pk" PRIMARY KEY("user_id","experiment_id","version_id","role"),
	CONSTRAINT "experiment_strategies_role" CHECK ("ktrader"."experiment_strategies"."role" in ('tests', 'produced', 'argues_against'))
);
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_strategies" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "mechanism" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "kill_if" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "seen_before" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "known_inputs" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "test_plan" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "luck_plan" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "worth" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "decides" jsonb;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "follows_id" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "not_before" date;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "waits_for" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD COLUMN "origin" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_readings" ADD CONSTRAINT "experiment_readings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_readings" ADD CONSTRAINT "experiment_readings_experiment" FOREIGN KEY ("user_id","experiment_id") REFERENCES "ktrader"."experiments"("user_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_steps" ADD CONSTRAINT "experiment_steps_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_steps" ADD CONSTRAINT "experiment_steps_experiment" FOREIGN KEY ("user_id","experiment_id") REFERENCES "ktrader"."experiments"("user_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."strategies" ADD CONSTRAINT "strategies_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_versions" ADD CONSTRAINT "strategy_versions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_versions" ADD CONSTRAINT "strategy_versions_strategy" FOREIGN KEY ("account_id","strategy_id") REFERENCES "ktrader"."strategies"("account_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_versions" ADD CONSTRAINT "strategy_versions_parent" FOREIGN KEY ("account_id","parent_version_id") REFERENCES "ktrader"."strategy_versions"("account_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_strategies" ADD CONSTRAINT "experiment_strategies_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_strategies" ADD CONSTRAINT "experiment_strategies_experiment" FOREIGN KEY ("user_id","experiment_id") REFERENCES "ktrader"."experiments"("user_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_strategies" ADD CONSTRAINT "experiment_strategies_version" FOREIGN KEY ("account_id","version_id") REFERENCES "ktrader"."strategy_versions"("account_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD CONSTRAINT "experiments_follows" FOREIGN KEY ("user_id","follows_id") REFERENCES "ktrader"."experiments"("user_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD CONSTRAINT "experiments_follows_another" CHECK ("ktrader"."experiments"."follows_id" <> "ktrader"."experiments"."id");
--> statement-breakpoint
ALTER TABLE "ktrader"."experiments" ADD CONSTRAINT "experiments_decides" CHECK ("ktrader"."experiments"."decides" is null or coalesce(jsonb_typeof("ktrader"."experiments"."decides" -> 'metric') = 'string' and jsonb_typeof("ktrader"."experiments"."decides" -> 'unit') = 'string' and jsonb_typeof("ktrader"."experiments"."decides" -> 'bar') = 'number' and "ktrader"."experiments"."decides" ->> 'direction' in ('at_least', 'at_most'), false));
--> statement-breakpoint
CREATE UNIQUE INDEX "experiment_readings_first_judge" ON "ktrader"."experiment_readings" USING btree ("user_id","experiment_id") WHERE "ktrader"."experiment_readings"."kind" = 'judge' and "ktrader"."experiment_readings"."corrects" is null;
--> statement-breakpoint
CREATE UNIQUE INDEX "experiment_readings_corrected_once" ON "ktrader"."experiment_readings" USING btree ("user_id","experiment_id","corrects");
--> statement-breakpoint
CREATE UNIQUE INDEX "strategy_versions_one_hash" ON "ktrader"."strategy_versions" USING btree ("account_id","content_hash");
--> statement-breakpoint
CREATE INDEX "experiment_strategies_version_id" ON "ktrader"."experiment_strategies" USING btree ("account_id","version_id");
--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."experiment_readings" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."experiment_readings"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."experiment_readings"."account_id" = (select nullif(current_setting('app.account_id', true), '')));
--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."experiment_readings" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_readings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."experiment_steps" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."experiment_steps"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."experiment_steps"."account_id" = (select nullif(current_setting('app.account_id', true), '')));
--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."experiment_steps" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_steps" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."strategies" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."strategies"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."strategies"."account_id" = (select nullif(current_setting('app.account_id', true), '')));
--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."strategies" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);
--> statement-breakpoint
ALTER TABLE "ktrader"."strategies" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."strategy_versions" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."strategy_versions"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."strategy_versions"."account_id" = (select nullif(current_setting('app.account_id', true), '')));
--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."strategy_versions" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);
--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_versions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."experiment_strategies" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."experiment_strategies"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."experiment_strategies"."account_id" = (select nullif(current_setting('app.account_id', true), '')));
--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."experiment_strategies" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);
--> statement-breakpoint
ALTER TABLE "ktrader"."experiment_strategies" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- What may never change. Each refusal names its rule as a constraint, and the store reads
-- that name (src/refusals.ts). The triggers hold for the owner of the tables as well.

-- A reading belongs to the account of its experiment, and takes the place of one of its own
-- kind or of none. The lock makes it wait for a change of the plan or the verdict.
CREATE FUNCTION "ktrader"."guard_reading"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
	about record;
BEGIN
	SELECT e.account_id, e.status, e.verdict, e.data ->> 'to' AS last_day INTO about FROM ktrader.experiments e
	WHERE e.user_id = NEW.user_id AND e.id = NEW.experiment_id FOR UPDATE;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'there is no experiment %', NEW.experiment_id USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'experiment_readings_experiment';
	END IF;
	NEW.account_id := about.account_id;
	-- An import says when a reading was taken. This says when it came in.
	NEW.added_ts := now();
	-- A verdict on other days is another experiment, with follows_id. A live reading goes on after
	-- the last day, and an old one may not name its days: sealed-experiments.ts looks at those.
	IF NEW.kind = 'judge' AND about.last_day IS NOT NULL
		AND (NEW.data_to IS NULL OR NEW.data_to > about.last_day::date)
	THEN
		RAISE EXCEPTION 'experiment % reads data up to %, and this judge reading does not say that it ends by then', NEW.experiment_id, about.last_day USING ERRCODE = 'restrict_violation', CONSTRAINT = 'experiment_readings_within_data';
	END IF;
	IF NEW.corrects IS NOT NULL AND NOT EXISTS (
		SELECT FROM ktrader.experiment_readings r
		WHERE r.user_id = NEW.user_id AND r.experiment_id = NEW.experiment_id AND r.n = NEW.corrects AND r.kind = NEW.kind
	) THEN
		RAISE EXCEPTION 'experiment % has no reading % of the kind %', NEW.experiment_id, NEW.corrects, NEW.kind USING ERRCODE = 'restrict_violation', CONSTRAINT = 'experiment_readings_corrects';
	END IF;
	IF NEW.kind = 'judge' AND about.status = 'done'
		AND ((NEW.passed AND about.verdict = 'fails') OR (NOT NEW.passed AND about.verdict = 'passes'))
	THEN
		RAISE EXCEPTION 'experiment % is done with the verdict %, and this reading says the opposite', NEW.experiment_id, about.verdict USING ERRCODE = 'restrict_violation', CONSTRAINT = 'experiments_verdict_fits_judge';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "fits_its_experiment" BEFORE INSERT ON "ktrader"."experiment_readings" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_reading"();
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."experiment_readings" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."experiment_readings" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint

-- Once a number is known, what was going to be tested is fixed. How the experiment stands, its
-- links and its title are not. One that was there before the import of the old record can still
-- get the mark of it, once, and with it the day of that record: the mark says that nobody
-- registered it before its result. A new column has to choose: lab-guards.test.ts asks.
-- And a verdict never says the opposite of the judge reading that counts, which is the one
-- that no other corrects.
CREATE FUNCTION "ktrader"."guard_experiment"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
	fixed text[] := ARRAY[
		'user_id', 'id', 'question', 'hypothesis', 'subject', 'variation', 'data', 'fingerprint', 'created_ts',
		'mechanism', 'kill_if', 'seen_before', 'known_inputs', 'test_plan', 'luck_plan', 'worth', 'decides',
		'follows_id', 'not_before', 'waits_for', 'origin', 'registered_by', 'imported'
	];
BEGIN
	IF OLD.imported IS NULL AND NEW.imported IS NOT NULL THEN
		fixed := array_remove(array_remove(fixed, 'imported'), 'created_ts');
	END IF;
	IF EXISTS (SELECT FROM ktrader.experiment_readings r WHERE r.user_id = OLD.user_id AND r.experiment_id = OLD.id) THEN
		-- The readings stay in their account, where the next check would not see them.
		IF NEW.account_id <> OLD.account_id THEN
			RAISE EXCEPTION 'experiment % has a reading and stays in its account', OLD.id USING ERRCODE = 'insufficient_privilege';
		END IF;
		IF EXISTS (SELECT FROM unnest(fixed) AS field WHERE to_jsonb(NEW) -> field IS DISTINCT FROM to_jsonb(OLD) -> field) THEN
			RAISE EXCEPTION 'experiment % has a reading, so its plan cannot change', OLD.id USING ERRCODE = 'restrict_violation', CONSTRAINT = 'experiments_plan_is_fixed';
		END IF;
	END IF;
	IF NEW.status = 'done' AND EXISTS (
		SELECT FROM ktrader.experiment_readings r
		WHERE r.user_id = NEW.user_id AND r.experiment_id = NEW.id AND r.kind = 'judge'
			AND ((r.passed AND NEW.verdict = 'fails') OR (NOT r.passed AND NEW.verdict = 'passes'))
			AND NOT EXISTS (
				SELECT FROM ktrader.experiment_readings later
				WHERE later.user_id = r.user_id AND later.experiment_id = r.experiment_id AND later.corrects = r.n
			)
	) THEN
		RAISE EXCEPTION 'the judge reading of experiment % says the opposite of the verdict %', NEW.id, NEW.verdict USING ERRCODE = 'restrict_violation', CONSTRAINT = 'experiments_verdict_fits_judge';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "keeps_its_plan" BEFORE UPDATE ON "ktrader"."experiments" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_experiment"();
--> statement-breakpoint

-- A version is never edited and never removed, published or not: another body is another
-- version. Its two dates are set later, each of them once.
CREATE FUNCTION "ktrader"."guard_strategy_version"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	IF TG_OP = 'DELETE'
		OR to_jsonb(NEW) - 'published_ts' - 'withdrawn_ts' IS DISTINCT FROM to_jsonb(OLD) - 'published_ts' - 'withdrawn_ts'
		OR (OLD.published_ts IS NOT NULL AND NEW.published_ts IS DISTINCT FROM OLD.published_ts)
		OR (OLD.withdrawn_ts IS NOT NULL AND NEW.withdrawn_ts IS DISTINCT FROM OLD.withdrawn_ts)
	THEN
		RAISE EXCEPTION 'strategy version % cannot change', OLD.id USING ERRCODE = 'restrict_violation', CONSTRAINT = 'strategy_versions_never_change';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "never_changes" BEFORE UPDATE OR DELETE ON "ktrader"."strategy_versions" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_strategy_version"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."strategy_versions" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint

-- A strategy is retired once, with the reason. Nothing else of it changes, and it never goes.
CREATE FUNCTION "ktrader"."guard_strategy"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	IF TG_OP = 'DELETE'
		OR to_jsonb(NEW) - 'retired_ts' - 'retired_why' IS DISTINCT FROM to_jsonb(OLD) - 'retired_ts' - 'retired_why'
		OR (OLD.retired_ts IS NOT NULL AND (NEW.retired_ts IS DISTINCT FROM OLD.retired_ts OR NEW.retired_why IS DISTINCT FROM OLD.retired_why))
	THEN
		RAISE EXCEPTION 'strategy % is only ever retired, once', OLD.id USING ERRCODE = 'restrict_violation', CONSTRAINT = 'strategies_only_retired';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "only_retired" BEFORE UPDATE OR DELETE ON "ktrader"."strategies" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_strategy"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."strategies" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."experiment_strategies" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."experiment_strategies" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint

-- \`ktrader_runtime\` gets every right on a table that \`ktrader_migrator\` makes
-- (scripts/logins.sql), and gets it again when that file runs after this one. So the rights
-- are taken back here, and the triggers above hold without that.
REVOKE ALL ON
	"ktrader"."experiment_readings", "ktrader"."experiment_strategies", "ktrader"."strategies", "ktrader"."strategy_versions"
FROM "ktrader_runtime";
--> statement-breakpoint

-- Rows are added and never removed. Only the steps of an experiment are a list that is
-- written again. What may change of a strategy or a version is named by its column.
GRANT SELECT, INSERT ON
	"ktrader"."experiment_readings", "ktrader"."experiment_strategies", "ktrader"."strategies", "ktrader"."strategy_versions"
TO "ktrader_app", "ktrader_operator", "ktrader_runtime";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "ktrader"."experiment_steps" TO "ktrader_app", "ktrader_operator", "ktrader_runtime";
--> statement-breakpoint
GRANT UPDATE ("retired_ts", "retired_why") ON "ktrader"."strategies" TO "ktrader_app", "ktrader_operator", "ktrader_runtime";
--> statement-breakpoint
GRANT UPDATE ("published_ts", "withdrawn_ts") ON "ktrader"."strategy_versions" TO "ktrader_app", "ktrader_operator", "ktrader_runtime";
--> statement-breakpoint
-- As 0007 has it for every table from before the app took a role for the owner's work.
DO $$
DECLARE
	name text;
	logins text := (
		SELECT string_agg(DISTINCT quote_ident(login), ', ')
		FROM unnest(ARRAY[current_user::text, 'ktrader_migrator', 'ktrader_runtime']) AS login
	);
BEGIN
	FOREACH name IN ARRAY ARRAY[
		'experiment_readings', 'experiment_steps', 'experiment_strategies', 'strategies', 'strategy_versions'
	] LOOP
		EXECUTE format('CREATE POLICY "before_accounts" ON ktrader.%I TO %s USING (account_id = ''owner'') WITH CHECK (account_id = ''owner'')', name, logins);
	END LOOP;
END $$;
`,
  },
  {
    tag: "0018_prediction_spot",
    when: 1798839904471,
    sql: `ALTER TABLE "ktrader"."predictions" ALTER COLUMN "model" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ALTER COLUMN "blended" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "spot_price" double precision;--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "spot_venue" text;--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "spot_ts" timestamp with time zone;`,
  },
  {
    tag: "0019_tenants",
    when: 1798853877599,
    sql: `CREATE TABLE "ktrader"."strategy_shares" (
	"account_id" text NOT NULL,
	"user_id" text NOT NULL,
	"version_id" text NOT NULL,
	"shared_ts" timestamp with time zone NOT NULL,
	"ended_ts" timestamp with time zone,
	CONSTRAINT "strategy_shares_account_id_user_id_version_id_pk" PRIMARY KEY("account_id","user_id","version_id"),
	CONSTRAINT "strategy_shares_version" CHECK ("ktrader"."strategy_shares"."version_id" ~ '^[^@]+@[1-9][0-9]*$')
);
--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_shares" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."user_profiles" (
	"account_id" text NOT NULL,
	"user_id" text NOT NULL,
	"email" text,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	CONSTRAINT "user_profiles_account_id_user_id_pk" PRIMARY KEY("account_id","user_id"),
	CONSTRAINT "user_profiles_email_form" CHECK ("ktrader"."user_profiles"."email" = lower("ktrader"."user_profiles"."email") and "ktrader"."user_profiles"."email" ~ '^[^[:space:]@]+@[^[:space:]@]+$')
);
--> statement-breakpoint
ALTER TABLE "ktrader"."user_profiles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_shares" ADD CONSTRAINT "strategy_shares_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_shares" ADD CONSTRAINT "strategy_shares_member" FOREIGN KEY ("account_id","user_id") REFERENCES "ktrader"."members"("account_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."user_profiles" ADD CONSTRAINT "user_profiles_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."user_profiles" ADD CONSTRAINT "user_profiles_member" FOREIGN KEY ("account_id","user_id") REFERENCES "ktrader"."members"("account_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_profiles_email" ON "ktrader"."user_profiles" USING btree ("email");--> statement-breakpoint
ALTER TABLE "ktrader"."users" ADD CONSTRAINT "users_one_super_user" CHECK ("ktrader"."users"."role" <> 'owner' or "ktrader"."users"."id" = 'owner');--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."strategy_shares" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."strategy_shares"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."strategy_shares"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."strategy_shares" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."user_profiles" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."user_profiles"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."user_profiles"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."user_profiles" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);
--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_shares" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ktrader"."user_profiles" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- A tenant sees what it was given and what its users are called. It gives itself nothing.
GRANT SELECT ON "ktrader"."strategy_shares", "ktrader"."user_profiles" TO "ktrader_app";
--> statement-breakpoint
GRANT UPDATE ("first_name", "last_name") ON "ktrader"."user_profiles" TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "ktrader"."strategy_shares", "ktrader"."user_profiles" TO "ktrader_operator";
`,
  },
  {
    tag: "0020_shared_market",
    when: 1798868370626,
    sql: `-- What markets paid belongs to nobody, and a tenant's own trades are read together with it:
-- without these no tenant but the owner's could read the record of its bots. Nobody changes
-- them with this role, and ktrader's own signals stay closed to it.
GRANT SELECT ON "ktrader"."outcomes", "ktrader"."market_payouts" TO "ktrader_app";
`,
  },
  {
    tag: "0021_sign_in",
    when: 1798870107598,
    sql: `CREATE TABLE "ktrader"."sign_in_links" (
	"account_id" text NOT NULL,
	"link_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"browser_hash" text NOT NULL,
	"created_ts" timestamp with time zone NOT NULL,
	"expires_ts" timestamp with time zone NOT NULL,
	"used_ts" timestamp with time zone,
	"code_hash" text,
	"code_tries" integer DEFAULT 0 NOT NULL,
	"done_ts" timestamp with time zone,
	CONSTRAINT "sign_in_links_account_id_link_hash_pk" PRIMARY KEY("account_id","link_hash"),
	CONSTRAINT "sign_in_links_hashes" CHECK ("ktrader"."sign_in_links"."link_hash" ~ '^[0-9a-f]{64}$' and "ktrader"."sign_in_links"."browser_hash" ~ '^[0-9a-f]{64}$' and ("ktrader"."sign_in_links"."code_hash" is null or "ktrader"."sign_in_links"."code_hash" ~ '^[0-9a-f]{64}$'))
);
--> statement-breakpoint
ALTER TABLE "ktrader"."sign_in_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."user_access" (
	"account_id" text NOT NULL,
	"user_id" text NOT NULL,
	"invited_ts" timestamp with time zone,
	"first_ts" timestamp with time zone,
	"last_ts" timestamp with time zone,
	"sessions_from_ts" timestamp with time zone,
	CONSTRAINT "user_access_account_id_user_id_pk" PRIMARY KEY("account_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."user_access" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ktrader"."sign_in_links" ADD CONSTRAINT "sign_in_links_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."sign_in_links" ADD CONSTRAINT "sign_in_links_member" FOREIGN KEY ("account_id","user_id") REFERENCES "ktrader"."members"("account_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."user_access" ADD CONSTRAINT "user_access_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ktrader"."user_access" ADD CONSTRAINT "user_access_member" FOREIGN KEY ("account_id","user_id") REFERENCES "ktrader"."members"("account_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sign_in_links_hash" ON "ktrader"."sign_in_links" USING btree ("link_hash");--> statement-breakpoint
CREATE INDEX "sign_in_links_browser" ON "ktrader"."sign_in_links" USING btree ("browser_hash");--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."sign_in_links" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."sign_in_links"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."sign_in_links"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."sign_in_links" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."user_access" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."user_access"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."user_access"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."user_access" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);
--> statement-breakpoint
ALTER TABLE "ktrader"."sign_in_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ktrader"."user_access" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Whether a session still counts is asked as the tenant. A tenant changes neither of the two.
GRANT SELECT ON "ktrader"."sign_in_links", "ktrader"."user_access" TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "ktrader"."sign_in_links", "ktrader"."user_access" TO "ktrader_operator";
`,
  },
  {
    tag: "0022_kalshi_key_facts",
    when: 1798870130207,
    sql: `ALTER TABLE "ktrader"."trading_connections" ADD COLUMN "key_type" text;--> statement-breakpoint
ALTER TABLE "ktrader"."trading_connections" ADD COLUMN "key_hint" text;--> statement-breakpoint
ALTER TABLE "ktrader"."trading_connections" ADD COLUMN "added_ts" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ktrader"."trading_connections" ADD CONSTRAINT "trading_connections_key_type" CHECK ("ktrader"."trading_connections"."key_type" in ('ed25519', 'rsa'));--> statement-breakpoint
-- A tenant reads what its key is, and still not the key: \`encrypted_key\` stays out of this list.
GRANT SELECT ("key_type", "key_hint", "added_ts") ON "ktrader"."trading_connections" TO "ktrader_app";
`,
  },
  {
    tag: "0023_strategy_offers",
    when: 1798870246646,
    sql: `CREATE TABLE "ktrader"."strategy_offers" (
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
`,
  },
  {
    tag: "0024_factory_ledger",
    when: 1798888041662,
    sql: `CREATE TABLE "ktrader"."factory_ledger" (
	"place" integer PRIMARY KEY NOT NULL,
	"id" text NOT NULL,
	"rev" integer NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"body" jsonb NOT NULL,
	"by" text NOT NULL,
	"cost" bigint,
	"usage" bigint,
	"prev_hash" text NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "factory_ledger_kind" CHECK ("ktrader"."factory_ledger"."kind" in ('idea', 'freeze', 'reading', 'verdict', 'scan', 'plant', 'lesson', 'ticket')),
	CONSTRAINT "factory_ledger_spent" CHECK ("ktrader"."factory_ledger"."cost" >= 0 and "ktrader"."factory_ledger"."usage" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ktrader"."factory_link" (
	"from_id" text NOT NULL,
	"to_id" text NOT NULL,
	"how" text NOT NULL,
	CONSTRAINT "factory_link_from_id_to_id_how_pk" PRIMARY KEY("from_id","to_id","how"),
	CONSTRAINT "factory_link_how" CHECK ("ktrader"."factory_link"."how" in ('came_from', 'tested_by', 'killed_by', 'rests_on', 'same_trades'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "factory_ledger_rev" ON "ktrader"."factory_ledger" USING btree ("id","rev");--> statement-breakpoint
CREATE INDEX "factory_ledger_ts" ON "ktrader"."factory_ledger" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "factory_link_to" ON "ktrader"."factory_link" USING btree ("to_id");--> statement-breakpoint

-- The ledger of the factory: what it tried, what came of it and what it is at. A row follows on the
-- newest one, and a thing gets its next revision. Whoever writes works the hashes out
-- (packages/core/src/factory/ledger-chain.ts). Here only the links of the chain are checked.
CREATE FUNCTION "ktrader"."guard_factory_ledger"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
	last record;
	known record;
BEGIN
	SELECT place, ts, hash INTO last FROM ktrader.factory_ledger ORDER BY place DESC LIMIT 1;
	IF NEW.place <> coalesce(last.place, 0) + 1
		OR NEW.prev_hash <> coalesce(last.hash, repeat('0', 64))
		OR NEW.ts < last.ts
		OR NEW.hash !~ '^[0-9a-f]{64}$'
	THEN
		RAISE EXCEPTION 'row % does not follow on the newest row of the ledger', NEW.place
			USING ERRCODE = 'check_violation', CONSTRAINT = 'factory_ledger_follows';
	END IF;
	SELECT rev, kind INTO known FROM ktrader.factory_ledger WHERE id = NEW.id ORDER BY rev DESC LIMIT 1;
	IF NEW.rev <> coalesce(known.rev, 0) + 1 OR NEW.kind <> coalesce(known.kind, NEW.kind) THEN
		RAISE EXCEPTION 'row % is not the next revision of %', NEW.place, NEW.id
			USING ERRCODE = 'check_violation', CONSTRAINT = 'factory_ledger_next';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "follows" BEFORE INSERT ON "ktrader"."factory_ledger" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_factory_ledger"();
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."factory_ledger" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."factory_ledger" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."factory_link" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."factory_link" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint

-- \`ktrader_runtime\` gets every right on a new table by default (scripts/logins.sql). The roles for
-- customers and for operators get none: this belongs to no account.
REVOKE ALL ON "ktrader"."factory_ledger", "ktrader"."factory_link" FROM "ktrader_runtime";
--> statement-breakpoint
GRANT SELECT, INSERT ON "ktrader"."factory_ledger", "ktrader"."factory_link" TO "ktrader_runtime";
`,
  },
  {
    tag: "0025_bench_moves",
    when: 1798897046100,
    sql: `-- The log of moves of the bench (src/schema-bench.ts). It only adds: an empty table that no bot
-- reads or writes. The app runs without it: CAN_WAIT in src/client.ts.
CREATE TABLE "ktrader"."bench_moves" (
	"account_id" text NOT NULL,
	"rule_hash" text NOT NULL,
	"series" text NOT NULL,
	"n" integer NOT NULL,
	"version" text,
	"name" text NOT NULL,
	"from_state" text,
	"to_state" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"by" text NOT NULL,
	"condition" text NOT NULL,
	"numbers" jsonb NOT NULL,
	"why" text NOT NULL,
	"candidate_place" integer,
	"experiment_id" text,
	"bot_ids" jsonb NOT NULL,
	CONSTRAINT "bench_moves_pk" PRIMARY KEY("account_id","rule_hash","series","n"),
	CONSTRAINT "bench_moves_from" CHECK ("ktrader"."bench_moves"."from_state" in ('live', 'resting', 'ready', 'candidate', 'paper', 'retired', 'idle')),
	CONSTRAINT "bench_moves_to" CHECK ("ktrader"."bench_moves"."to_state" in ('live', 'resting', 'ready', 'candidate', 'paper', 'retired', 'idle')),
	CONSTRAINT "bench_moves_first" CHECK ("ktrader"."bench_moves"."n" >= 1 and ("ktrader"."bench_moves"."n" = 1) = ("ktrader"."bench_moves"."from_state" is null)),
	CONSTRAINT "bench_moves_moves" CHECK ("ktrader"."bench_moves"."from_state" <> "ktrader"."bench_moves"."to_state")
);
--> statement-breakpoint
ALTER TABLE "ktrader"."bench_moves" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ktrader"."bench_moves" ADD CONSTRAINT "bench_moves_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "bench_moves_at" ON "ktrader"."bench_moves" USING btree ("account_id","at");
--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."bench_moves" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."bench_moves"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."bench_moves"."account_id" = (select nullif(current_setting('app.account_id', true), '')));
--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."bench_moves" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);
--> statement-breakpoint
ALTER TABLE "ktrader"."bench_moves" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- A move that was seen is never changed and never goes. The triggers hold for every login, the
-- owner of the tables as well.
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."bench_moves" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."bench_moves" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint

-- \`ktrader_runtime\` gets every right on a new table by default (scripts/logins.sql), and gets it
-- again when that file runs after this one. So the rights are taken back here, and the triggers
-- above hold without that.
REVOKE ALL ON "ktrader"."bench_moves" FROM "ktrader_runtime";
--> statement-breakpoint
GRANT SELECT, INSERT ON "ktrader"."bench_moves" TO "ktrader_app", "ktrader_operator", "ktrader_runtime";
--> statement-breakpoint
-- As 0007 has it for every table that the owner's work reaches without a role: the bench is read
-- and the job writes with the owner's own handle.
DO $$
DECLARE
	logins text := (
		SELECT string_agg(DISTINCT quote_ident(login), ', ')
		FROM unnest(ARRAY[current_user::text, 'ktrader_migrator', 'ktrader_runtime']) AS login
	);
BEGIN
	EXECUTE format('CREATE POLICY "before_accounts" ON ktrader.bench_moves TO %s USING (account_id = ''owner'') WITH CHECK (account_id = ''owner'')', logins);
END $$;
`,
  },
]
