-- The Lab's store (src/schema-lab.ts): the plan, the readings and the steps of an experiment,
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
	-- Other days are another experiment, with follows_id. What an agent may see goes by the days
	-- of the experiment (sealed-experiments.ts), so a reading of later or unnamed days would pass it.
	IF about.last_day IS NOT NULL
		AND (NEW.data_to IS NULL OR to_char(NEW.data_to, 'YYYY-MM-DD') COLLATE "C" > about.last_day)
	THEN
		RAISE EXCEPTION 'experiment % reads data up to %, and this reading does not say that it ends by then', NEW.experiment_id, about.last_day USING ERRCODE = 'restrict_violation', CONSTRAINT = 'experiment_readings_within_data';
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

-- `ktrader_runtime` gets every right on a table that `ktrader_migrator` makes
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
