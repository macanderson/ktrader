-- The same as `market-rows.sql` for the official index: `asset` is its id, such as "TESTI".
SELECT 'index_1s' AS table, recv_ns, node, src_key, src_line, ts_ms, sent_ms, index_id, body
FROM lake.index_1s
WHERE index_id = {asset:String} AND recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
ORDER BY recv_ns, src_key, src_line
