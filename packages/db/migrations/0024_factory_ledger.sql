CREATE TABLE "ktrader"."factory_ledger" (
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

-- `ktrader_runtime` gets every right on a new table by default (scripts/logins.sql). The roles for
-- customers and for operators get none: this belongs to no account.
REVOKE ALL ON "ktrader"."factory_ledger", "ktrader"."factory_link" FROM "ktrader_runtime";
--> statement-breakpoint
GRANT SELECT, INSERT ON "ktrader"."factory_ledger", "ktrader"."factory_link" TO "ktrader_runtime";
