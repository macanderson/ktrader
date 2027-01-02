-- The same as `market-rows.sql` for the official index: `asset` is its id, such as "TESTI". That file says why it names
-- the files of the day.
WITH
    (
        SELECT extract(engine_full, '//(?:[^/.:]+[.:][^/]+/)?([^/.]+)(?:[.]s3[.][^/]+)?/v1/')
        FROM system.tables
        WHERE database = 'lake' AND name = 'index_1s_older'
    ) AS bucket,
    files AS
    (
        SELECT replaceRegexpOne(src_key,
            '^tape/v1/node=([^/]+)/(date=[^/]+/hour=[^/]+)/stream=([^/]+)/([0-9]+(?:[.]cut)?)[.]tsv(?:[.]zst)?$', '/\\2/\\3.\\1.\\4.parquet') AS object
        FROM lake.loaded_fast
        WHERE match(src_key, '^tape/v1/node=[^/]+/date=[^/]+/hour=[^/]+/stream=index/')
            AND toUInt64OrZero(extract(src_key, '/([0-9]+)[^/]*$')) >= {from_ns:UInt64} - {from_ns:UInt64} % 300000000000
            AND toUInt64OrZero(extract(src_key, '/([0-9]+)[^/]*$')) < {until_ns:UInt64} + 300000000000
    )
SELECT 'index_1s' AS table, recv_ns, node, src_key, src_line, ts_ms, sent_ms, index_id, body
FROM lake.index_1s_older
WHERE _path IN (SELECT concat(bucket, '/v1/index_1s', object) FROM files)
    AND index_id = {asset:String} AND recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
ORDER BY recv_ns, src_key, src_line
