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
]
