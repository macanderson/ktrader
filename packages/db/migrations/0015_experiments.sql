-- The experiment registry: one row is one research experiment, so that nothing is tested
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
