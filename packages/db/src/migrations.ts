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
]
