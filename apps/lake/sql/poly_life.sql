-- poly_life: what happens to a market beside prices: `new_market`, `market_resolved` and `tick_size_change`.
-- One row an event. poly_frames.sql says what `part`, condition_id and asset_id are. under_frames.sql, part 1: the
-- common columns.
-- `body` is the whole event. Its columns are for asking: a column is NULL or [] when the field is missing or has
-- another form, and nothing is lost by that. For a frame of one event `body` is its own text, for an event out of a
-- list ClickHouse has written it anew: not always the same text, and a number through a float (under_frames.sql,
-- part 1, says what that can change).
-- `extra` names only fields that Polymarket's docs do not list for these events. Not `{}` means: somebody looks.
-- asset_id is '' except for `tick_size_change`. asset_ids are the outcomes of the market, in the order of outcomes.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    ifNull(poly_ms(item, 'timestamp'), 0) AS ts_ms,
    toInt64(0) AS sent_ms,
    concat('{', under_left(item, map('event_type', 1, 'timestamp', 1, 'market', 1, 'asset_id', 1,
        'old_tick_size', 1, 'new_tick_size', 1,
        'id', 1, 'question', 1, 'slug', 1, 'description', 1, 'assets_ids', 1, 'outcomes', 1, 'event_message', 1, 'tags', 1,
        'condition_id', 1, 'active', 1, 'clob_token_ids', 1, 'sports_market_type', 1, 'line', 1, 'game_start_time', 1,
        'order_price_min_tick_size', 1, 'group_item_title', 1, 'taker_base_fee', 1, 'fees_enabled', 1, 'fee_schedule', 1,
        'winning_asset_id', 1, 'winning_outcome', 1)), '}') AS extra,
    under_key(item, 'market') AS condition_id,
    under_key(item, 'asset_id') AS asset_id,
    stream,
    part,
    event_type,
    under_text(item, 'id') AS market_id,
    under_text(item, 'question') AS question,
    under_text(item, 'slug') AS slug,
    poly_texts(item, 'assets_ids') AS asset_ids,
    poly_texts(item, 'outcomes') AS outcomes,
    under_text(item, 'winning_asset_id') AS winning_asset_id,
    under_text(item, 'winning_outcome') AS winning_outcome,
    under_text_decimal(item, 'old_tick_size') AS old_tick_size,
    under_text_decimal(item, 'new_tick_size') AS new_tick_size,
    item AS body
FROM poly_items
WHERE goes_to = 'poly_life'
