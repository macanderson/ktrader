-- The words, prices and quantities that the app writes are now the only ones the
-- database takes, and what was traded can no longer go with the person or the run.
--
-- NOT VALID: only new rows are looked at here, so the tables are locked for a
-- moment and not for as long as it takes to read them. 0002 looks at the old rows.
ALTER TABLE "ktrader"."bot_equity" DROP CONSTRAINT "bot_equity_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" DROP CONSTRAINT "bot_fills_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" DROP CONSTRAINT "bot_orders_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" DROP CONSTRAINT "bot_runs_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_equity" ADD CONSTRAINT "bot_equity_user_id_run_id_bot_runs_user_id_id_fk" FOREIGN KEY ("user_id","run_id") REFERENCES "ktrader"."bot_runs"("user_id","id") ON DELETE restrict ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD CONSTRAINT "bot_fills_user_id_run_id_bot_runs_user_id_id_fk" FOREIGN KEY ("user_id","run_id") REFERENCES "ktrader"."bot_runs"("user_id","id") ON DELETE restrict ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_user_id_run_id_bot_runs_user_id_id_fk" FOREIGN KEY ("user_id","run_id") REFERENCES "ktrader"."bot_runs"("user_id","id") ON DELETE restrict ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ADD CONSTRAINT "bot_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "ktrader"."users"("id") ON DELETE restrict ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" ADD CONSTRAINT "api_credentials_exchange" CHECK ("ktrader"."api_credentials"."exchange" in ('kalshi', 'kalshi_demo')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" ADD CONSTRAINT "api_credentials_permission" CHECK ("ktrader"."api_credentials"."permission" in ('read', 'trade')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD CONSTRAINT "bot_fills_book" CHECK ("ktrader"."bot_fills"."book" in ('bid', 'ask')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD CONSTRAINT "bot_fills_price" CHECK ("ktrader"."bot_fills"."price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" ADD CONSTRAINT "bot_fills_qty" CHECK ("ktrader"."bot_fills"."qty" >= 0) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_book" CHECK ("ktrader"."bot_orders"."book" in ('bid', 'ask')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_tif" CHECK ("ktrader"."bot_orders"."tif" in ('ioc', 'gtc')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_status" CHECK ("ktrader"."bot_orders"."status" in ('pending', 'resting', 'filled', 'canceled', 'rejected', 'unknown')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_price" CHECK ("ktrader"."bot_orders"."price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_avg_price" CHECK ("ktrader"."bot_orders"."avg_price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_qty" CHECK ("ktrader"."bot_orders"."qty" >= 0) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" ADD CONSTRAINT "bot_orders_filled_qty" CHECK ("ktrader"."bot_orders"."filled_qty" >= 0 and "ktrader"."bot_orders"."filled_qty" <= "ktrader"."bot_orders"."qty") NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ADD CONSTRAINT "bot_runs_mode" CHECK ("ktrader"."bot_runs"."mode" in ('paper', 'demo', 'live')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" ADD CONSTRAINT "bot_runs_stop_reason" CHECK ("ktrader"."bot_runs"."stop_reason" in ('stopped_by_owner', 'daily_loss', 'total_loss', 'drawdown', 'stale_data', 'too_many_errors', 'unknown_order', 'position_mismatch', 'expired', 'shutdown')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."news_items" ADD CONSTRAINT "news_items_impact" CHECK ("ktrader"."news_items"."impact" in (1, 2, 3)) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."news_items" ADD CONSTRAINT "news_items_topics" CHECK ("ktrader"."news_items"."topics" <@ array['rates', 'inflation', 'jobs', 'regulation', 'exchange', 'network', 'options', 'politics', 'market']::text[]) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" ADD CONSTRAINT "outcomes_kind" CHECK ("ktrader"."outcomes"."kind" in ('updown', 'above', 'range', 'other')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" ADD CONSTRAINT "outcomes_result" CHECK ("ktrader"."outcomes"."result" in ('yes', 'no')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" ADD CONSTRAINT "outcomes_volume" CHECK ("ktrader"."outcomes"."volume" >= 0) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_verdict" CHECK ("ktrader"."predictions"."verdict" in ('trade', 'fair_price', 'unproven', 'no_quote', 'wide_spread', 'stale_data', 'just_opened', 'closing', 'news_window', 'no_room')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_side" CHECK ("ktrader"."predictions"."side" in ('yes', 'no')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_kind" CHECK ("ktrader"."predictions"."kind" in ('updown', 'above', 'range', 'other')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_index_source" CHECK ("ktrader"."predictions"."index_source" in ('official', 'estimate')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_price" CHECK ("ktrader"."predictions"."price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_max_price" CHECK ("ktrader"."predictions"."max_price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_bid" CHECK ("ktrader"."predictions"."bid" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_ask" CHECK ("ktrader"."predictions"."ask" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_contracts" CHECK ("ktrader"."predictions"."contracts" >= 0) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."tier_results" ADD CONSTRAINT "tier_results_tier" CHECK ("ktrader"."tier_results"."tier" in ('retail', 'mid', 'whale', 'mega')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."trials" ADD CONSTRAINT "trials_verdict" CHECK ("ktrader"."trials"."verdict" in ('loses', 'too_few', 'could_be_luck', 'promising')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."users" ADD CONSTRAINT "users_role" CHECK ("ktrader"."users"."role" in ('owner', 'member')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_taker" CHECK ("ktrader"."whale_orders"."taker" in ('yes', 'no')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_tier" CHECK ("ktrader"."whale_orders"."tier" in ('retail', 'mid', 'whale', 'mega')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_direction" CHECK ("ktrader"."whale_orders"."direction" in (-1, 0, 1)) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_avg_price" CHECK ("ktrader"."whale_orders"."avg_price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_worst_price" CHECK ("ktrader"."whale_orders"."worst_price" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" ADD CONSTRAINT "whale_orders_qty" CHECK ("ktrader"."whale_orders"."qty" >= 0) NOT VALID;