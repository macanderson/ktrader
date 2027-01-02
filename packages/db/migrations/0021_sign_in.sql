CREATE TABLE "ktrader"."sign_in_links" (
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
