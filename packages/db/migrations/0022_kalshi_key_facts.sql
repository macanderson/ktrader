ALTER TABLE "ktrader"."trading_connections" ADD COLUMN "key_type" text;--> statement-breakpoint
ALTER TABLE "ktrader"."trading_connections" ADD COLUMN "key_hint" text;--> statement-breakpoint
ALTER TABLE "ktrader"."trading_connections" ADD COLUMN "added_ts" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ktrader"."trading_connections" ADD CONSTRAINT "trading_connections_key_type" CHECK ("ktrader"."trading_connections"."key_type" in ('ed25519', 'rsa'));--> statement-breakpoint
-- A tenant reads what its key is, and still not the key: `encrypted_key` stays out of this list.
GRANT SELECT ("key_type", "key_hint", "added_ts") ON "ktrader"."trading_connections" TO "ktrader_app";
