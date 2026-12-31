\set ON_ERROR_STOP on
SET synchronous_commit = off;

CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
CREATE SCHEMA fill;

CREATE UNLOGGED TABLE fill.chunk AS
SELECT ((row_number() OVER (ORDER BY md5(verse_id::text)) - 1) / 8)::int AS id, text
FROM verses
WHERE version_id = (SELECT id FROM bible_versions WHERE version_key = 'NASB1995');

CREATE UNLOGGED TABLE fill.prose_chunk AS
SELECT id, left(rpad(string_agg(text, ' '), 1000, ' and the word went out'), 1000) AS body
FROM fill.chunk GROUP BY id;
CREATE UNIQUE INDEX ON fill.prose_chunk (id);
ANALYZE fill.prose_chunk;

CREATE FUNCTION fill.other_script(value text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT translate(lower(value), 'abcdefghijklmnopqrstuvwxyz', 'абцдефгхийклмнопярстувжьыз')
$$;

CREATE FUNCTION fill.prose(seed bigint, size int) RETURNS text LANGUAGE sql AS $$
  SELECT left(string_agg(c.body, E'\n\n' ORDER BY i), size)
  FROM generate_series(1, size / 1000 + 1) AS i
  JOIN fill.prose_chunk c
    ON c.id = (seed * 7919 + i * 104729) % (SELECT count(*) FROM fill.prose_chunk)
$$;

