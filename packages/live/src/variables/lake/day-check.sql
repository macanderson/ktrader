-- Whether a day of the lake can be read whole: as which login, how many files of the day and of what it needs before it are
-- hidden until their rows are sorted (`apps/lake/hidden.go`), and how many hours have their minute bars. One file without a
-- name hides all of them.
--
--   day, day_before   "2030-01-02" and "2030-01-01"
--   minutes_from      the first hour whose minute bars are needed: "2030-01-01/hour=23". The last one is the day's own
--
-- The bars come only with a walk through the past (`apps/lake/past`), which stores a file for each hour that it asked, also
-- for one without a bar.
SELECT currentUser() AS login, count() AS hidden,
    (
        SELECT uniqExact(extract(src_key, '/date=([0-9-]+/hour=[0-9]+)/')) FROM lake.loaded_fast
        WHERE src_key >= concat('rest/v1/date=', {minutes_from:String}, '/') AND src_key < concat('rest/v1/date=', {day:String}, '/hour=24')
            AND src_key LIKE '%/stream=past-candles/%'
    ) AS minute_hours
FROM lake_load.unsorted
WHERE src_key = '' OR extract(src_key, 'date=([0-9-]+)') BETWEEN least({day_before:String}, left({minutes_from:String}, 10)) AND {day:String}
