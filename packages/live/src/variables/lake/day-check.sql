-- Whether a day of the lake can be read whole: as which login, and how many files of the day and of the evening
-- before it are hidden until their rows are sorted (`apps/lake/hidden.go`). One without a name hides all of them.
SELECT currentUser() AS login, count() AS hidden
FROM lake_load.unsorted
WHERE src_key = '' OR extract(src_key, 'date=([0-9-]+)') IN ({day_before:String}, {day:String})
