ALTER TABLE "ktrader"."predictions" ALTER COLUMN "model" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ALTER COLUMN "blended" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "spot_price" double precision;--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "spot_venue" text;--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "spot_ts" timestamp with time zone;