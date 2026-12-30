CREATE TABLE "ktrader"."deleted_runs" (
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
