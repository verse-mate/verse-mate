\set ON_ERROR_STOP on
SET synchronous_commit = off;

INSERT INTO explanations (type, explanation, chapter_id, version, is_active, language_code)
SELECT s.type::explanation_type_enum,
  CASE WHEN s.lang IN ('ru', 'uk') THEN fill.other_script(body.text) ELSE body.text END,
  c.chapter_id, s.version, s.active, s.lang
FROM (VALUES
  ('en-US', 'summary', 1, false, 1189, 2967), ('en-US', 'summary', 2, true, 1189, 2967),
  ('en-US', 'detailed', 1, false, 1189, 14500), ('en-US', 'detailed', 2, true, 1189, 13836),
  ('es-MX', 'summary', 1, true, 1189, 3000), ('es-MX', 'detailed', 1, true, 1189, 14000),
  ('pt-BR', 'summary', 1, true, 1189, 3000), ('pt-BR', 'detailed', 1, true, 1189, 14000),
  ('ro-RO', 'summary', 1, true, 1189, 3000), ('ro-RO', 'detailed', 1, true, 1189, 14000),
  ('uk', 'summary', 1, true, 1189, 3079), ('uk', 'detailed', 1, true, 1189, 14288),
  ('ru', 'summary', 1, false, 426, 3079), ('ru', 'summary', 2, true, 1139, 3079),
  ('ru', 'detailed', 1, false, 322, 14288), ('ru', 'detailed', 2, true, 1139, 14288),
  ('de', 'summary', 1, true, 158, 3000)
) AS s(lang, type, version, active, chapters, size)
JOIN chapters c ON c.chapter_id <= (SELECT min(chapter_id) FROM chapters) + s.chapters - 1
CROSS JOIN LATERAL (
  SELECT fill.prose(c.chapter_id * 31 + length(s.lang || s.type) + ascii(s.lang) + s.version, s.size) AS text
) body
ORDER BY md5(s.lang || s.type || s.version || c.chapter_id);
