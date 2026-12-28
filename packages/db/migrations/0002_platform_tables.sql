CREATE TABLE "ktrader"."accounts" (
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
CREATE TABLE "ktrader"."strategy_packages" (
	"id" text NOT NULL,
	"version" integer NOT NULL,
	"contract_type_id" text NOT NULL,
	"account_id" text,
	"name" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"checksum" text NOT NULL,
	"state" text NOT NULL,
	"created_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "strategy_packages_id_version_pk" PRIMARY KEY("id","version"),
	CONSTRAINT "strategy_packages_state" CHECK ("ktrader"."strategy_packages"."state" in ('draft', 'published')),
	CONSTRAINT "strategy_packages_version" CHECK ("ktrader"."strategy_packages"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "ktrader"."strategy_packages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ktrader"."strategy_state" (
	"strategy_id" text PRIMARY KEY NOT NULL,
	"on_sale" boolean NOT NULL,
	"places" integer,
	"changed_ts" timestamp with time zone NOT NULL
);
--> statement-breakpoint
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
ALTER TABLE "ktrader"."strategy_packages" ADD CONSTRAINT "strategy_packages_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "ktrader"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
CREATE INDEX "strategy_packages_account" ON "ktrader"."strategy_packages" USING btree ("account_id");--> statement-breakpoint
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
CREATE VIEW "ktrader"."strategy_names" WITH (security_barrier = true) AS (select id, version, contract_type_id, name from ktrader.strategy_packages where account_id is null and state = 'published');--> statement-breakpoint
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
CREATE POLICY "account" ON "ktrader"."signals" AS PERMISSIVE FOR SELECT TO "ktrader_app" USING (exists (select 1 from ktrader.access_grants g where g.account_id = (select nullif(current_setting('app.account_id', true), '')) and g.contract_type_id = "ktrader"."signals"."contract_type_id" and g.feature = 'signals' and g.from_ts <= now() and (g.until_ts is null or g.until_ts > now())) and (exists (select 1 from ktrader.strategy_state s where s.strategy_id = "ktrader"."signals"."strategy_id" and s.on_sale) or exists (select 1 from ktrader.access_grants g where g.account_id = (select nullif(current_setting('app.account_id', true), '')) and g.contract_type_id = "ktrader"."signals"."contract_type_id" and g.strategy_id = "ktrader"."signals"."strategy_id" and g.from_ts <= now() and (g.until_ts is null or g.until_ts > now()))));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."signals" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."statement_adjustments" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."statement_adjustments"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."statement_adjustments"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."statement_adjustments" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."statement_parts" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."statement_parts"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."statement_parts"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."statement_parts" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."statement_trades" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."statement_trades"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."statement_trades"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."statement_trades" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."strategy_packages" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."strategy_packages"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."strategy_packages"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."strategy_packages" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."subscription_items" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."subscription_items"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."subscription_items"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."subscription_items" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."subscriptions" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."subscriptions"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."subscriptions"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."subscriptions" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "account" ON "ktrader"."trading_connections" AS PERMISSIVE FOR ALL TO "ktrader_app" USING ("ktrader"."trading_connections"."account_id" = (select nullif(current_setting('app.account_id', true), ''))) WITH CHECK ("ktrader"."trading_connections"."account_id" = (select nullif(current_setting('app.account_id', true), '')));--> statement-breakpoint
CREATE POLICY "operator" ON "ktrader"."trading_connections" AS PERMISSIVE FOR ALL TO "ktrader_operator" USING (true) WITH CHECK (true);