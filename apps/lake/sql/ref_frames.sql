-- ref_frames: what the files of the reference recorder (`rest/v1/`, apps/lake/reference) share. Run it first, then
-- ref_series.sql, ref_events.sql, ref_markets.sql, ref_milestones.sql, ref_live.sql and ref_notes.sql.

-- 1 for a note of `ref_notes.sql` that holds nothing that Kalshi says of a market: what was asked, and what came of
-- it. It may name a market. This list is the only one: a new event of the recorder is kept shut until it is here.
CREATE OR REPLACE FUNCTION ref_open_note AS (event) -> event IN ('page', 'failed', 'refused', 'unknown');
