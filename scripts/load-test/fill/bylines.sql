\set ON_ERROR_STOP on
SET synchronous_commit = off;

INSERT INTO explanations (type, explanation, chapter_id, version, is_active, language_code)
SELECT 'byline', string_agg(
    format(E'## %s %s:%s\n\n{verse:%s %s:%s}\n\n', b.name, c.chapter_number, v.verse_number, b.name, c.chapter_number, v.verse_number)
    || CASE WHEN s.lang IN ('ru', 'uk') THEN fill.other_script(note.text) ELSE note.text END,
    E'\n\n' ORDER BY v.verse_number),
  c.chapter_id, s.version, s.active, s.lang
FROM (VALUES
  ('en-US', 1, false, 1189, 650), ('en-US', 2, true, 1189, 270),
  ('es-MX', 1, true, 1189, 280), ('pt-BR', 1, true, 1189, 280), ('ro-RO', 1, true, 1189, 280),
  ('uk', 1, true, 1189, 290), ('ru', 1, false, 396, 290), ('ru', 2, true, 1139, 290),
  ('de', 1, true, 158, 300)
) AS s(lang, version, active, chapters, size)
JOIN chapters c ON c.chapter_id <= (SELECT min(chapter_id) FROM chapters) + s.chapters - 1
JOIN books b ON b.book_id = c.book_id
JOIN verses v ON v.chapter_id = c.chapter_id
  AND v.version_id = (SELECT id FROM bible_versions WHERE version_key = 'NASB1995')
CROSS JOIN LATERAL (
  SELECT substr(p.body, 1 + (v.verse_id % 300), s.size) AS text
  FROM fill.prose_chunk p WHERE p.id = (v.verse_id * 13 + ascii(s.lang) + s.version) % (SELECT count(*) FROM fill.prose_chunk)
) note
GROUP BY s.lang, s.version, s.active, c.chapter_id
ORDER BY md5(s.lang || s.version || c.chapter_id);
