-- Whether a day of the lake can be read whole: as which login, how many files of the day and of the evening before it are
-- hidden until their rows are sorted (`apps/lake/hidden.go`), and how many of its 24 hours have their minute bars. One file
-- without a name hides all of them. The bars come days later, with the walk through the past (`apps/lake/past`).
SELECT currentUser() AS login, count() AS hidden,
    (
        SELECT uniqExact(extract(src_key, '/hour=([0-9]+)/')) FROM lake.loaded_fast
        WHERE startsWith(src_key, concat('rest/v1/date=', {day:String}, '/')) AND src_key LIKE '%/stream=past-candles/%'
    ) AS minute_hours
FROM lake_load.unsorted
WHERE src_key = '' OR extract(src_key, 'date=([0-9-]+)') IN ({day_before:String}, {day:String})
