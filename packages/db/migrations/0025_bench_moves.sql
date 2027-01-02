-- The log of moves of the bench (src/schema-bench.ts). It only adds: an empty table that no bot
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

-- `ktrader_runtime` gets every right on a new table by default (scripts/logins.sql), and gets it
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
