-- Writes the statements that open the tables of the database `lake`: one row, one statement. door.sh
-- runs them in this order. Parameter `hold`: a number of days, or `none`.
WITH
    -- Open whole, because anybody can get those days elsewhere. The contract names them:
    -- `notes/platform/all-data/SPEC.md` of ktrader-data, "The door". What is not in this list is held.
    ['trades', 'perp_trades', 'under_trades', 'poly_trades', 'candles_1m', 'index_1s', 'index_5hz', 'life',
        'poly_life', 'poly_markets', 'ref_series', 'ref_events', 'ref_markets', 'ref_milestones', 'ref_live',
        'match', 'loaded'] AS open_tables,
    -- A read says what it is for, or it ends with this message.
    $$NOT throwIf(length(trimBoth(getSetting('log_comment'))) < 20, 'Say what this read is for: the setting log_comment, an issue, plan or run and why, 20 characters or more')$$ AS purpose,
    -- Files that are to be sorted again by what is kept shut: nobody but the loader reads a row of them until they
    -- are. The empty name is there until a loader has looked, and then no row is given at all. ../hidden.go.
    $$'' NOT IN (SELECT src_key FROM lake_load.unsorted) AND src_key NOT IN (SELECT src_key FROM lake_load.unsorted) AND $$ AS sorted,
    -- Whole UTC days: a day opens for `author` once it ended so many days ago. A line whose time nobody could read
    -- has 0 there and no day: it stays shut.
    if({hold:String} = 'none', '0', concat(
        $$recv_ns > 0 AND recv_ns < toUnixTimestamp64Nano(toDateTime64(toDate(now('UTC')) - $$, {hold:String}, $$, 9, 'UTC'))$$)) AS old_enough,
    tables AS
    (
        SELECT
            name,
            concat('lake.`', name, '`') AS address,
            -- A policy holds on these two kinds: door.test.mjs tries both. No other kind is opened.
            engine LIKE '%MergeTree' OR engine = 'S3' AS has_rows,
            -- A view that reads with the rights of the asker needs no policy: its tables have theirs.
            engine = 'View' AND NOT match(create_table_query, 'SQL SECURITY (DEFINER|NONE)') AS passes_on,
            has(open_tables, replaceRegexpOne(name, '_(fast|older)$', '')) AS open,
            -- Every table that the loader makes has the file of each row.
            if(name IN (SELECT table FROM system.columns WHERE database = 'lake' AND name = 'src_key'), sorted, '') AS only_sorted
        FROM system.tables
        -- A name with other signs could change the statement that it is put into. Such a table stays shut.
        WHERE database = 'lake' AND match(name, '^[A-Za-z0-9_]+$')
    )
SELECT statement
FROM
(
    SELECT 1 AS step, name, arrayJoin([
        concat('CREATE ROW POLICY OR REPLACE author ON ', address, ' USING ',
            if(open, '', concat(old_enough, ' AND ')), only_sorted, purpose, ' TO author;'),
        concat('CREATE ROW POLICY OR REPLACE judge ON ', address, ' USING ', only_sorted, purpose, ' TO judge;'),
        -- Without this one a policy for some logins may leave the others with no row at all.
        concat('CREATE ROW POLICY OR REPLACE others ON ', address, ' USING 1 TO ALL EXCEPT author, judge;')
    ]) AS statement
    FROM tables
    WHERE has_rows
    UNION ALL
    SELECT 2 AS step, '' AS name, concat('GRANT ',
        -- The policies ask `unsorted` with the rights of the asker. It holds names of files and nothing of a market.
        if(count() = 0, 'NONE ON *.*', concat(arrayStringConcat(groupArray(concat('SELECT ON ', address)), ', '), ', SELECT ON lake_load.unsorted')),
        ' TO author, judge WITH REPLACE OPTION;') AS statement
    FROM tables
    WHERE has_rows OR passes_on
)
ORDER BY step, name
