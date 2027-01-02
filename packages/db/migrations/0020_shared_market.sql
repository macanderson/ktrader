-- What markets paid belongs to nobody, and a tenant's own trades are read together with it:
-- without these no tenant but the owner's could read the record of its bots. Nobody changes
-- them with this role, and ktrader's own signals stay closed to it.
GRANT SELECT ON "ktrader"."outcomes", "ktrader"."market_payouts" TO "ktrader_app";
