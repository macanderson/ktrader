CREATE TABLE "ktrader"."strategy_shares" (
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
