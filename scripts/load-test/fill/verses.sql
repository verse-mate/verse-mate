\set ON_ERROR_STOP on
SET synchronous_commit = off;

INSERT INTO verses (chapter_id, verse_number, text, version_id, tokens)
SELECT v.chapter_id, v.verse_number, t.text, bv.id,
  CASE WHEN bv.version_key <> 'KJV' AND v.verse_id % 10 <> 0 THEN (
    SELECT jsonb_agg(
      CASE WHEN n % 3 = 0 THEN jsonb_build_object('text', word)
      ELSE jsonb_build_object('text', word, 'strongs', 'G' || (1000 + (v.verse_id + n) % 4000)) END
      ORDER BY n)
    FROM regexp_split_to_table(t.text, '(?<= )') WITH ORDINALITY AS w(word, n)
  ) END
FROM verses v
JOIN bible_versions base ON base.id = v.version_id AND base.version_key = 'NASB1995'
CROSS JOIN bible_versions bv
CROSS JOIN LATERAL (
  SELECT CASE WHEN bv.language_code IN ('ru', 'uk', 'hi')
    THEN fill.other_script(v.text) ELSE v.text END AS text
) t
WHERE bv.id <> base.id AND bv.version_key = :'version'
ORDER BY v.verse_id
ON CONFLICT DO NOTHING;

