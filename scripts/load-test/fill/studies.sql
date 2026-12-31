\set ON_ERROR_STOP on
SET synchronous_commit = off;

INSERT INTO studies (book_id, chapter, content)
SELECT book_id, chapter_number, jsonb_build_object('body', fill.prose(chapter_id, 46000))
FROM chapters ON CONFLICT DO NOTHING;

INSERT INTO study_translations (study_id, language_code, translated_content)
SELECT s.study_id, l.code, jsonb_build_object('body', fill.prose(s.study_id * 17 + l.n, 46000))
FROM studies s CROSS JOIN unnest(ARRAY['es-MX', 'uk', 'pt-BR', 'ru', 'ro-RO']) WITH ORDINALITY AS l(code, n)
ON CONFLICT DO NOTHING;
