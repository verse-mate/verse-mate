\set ON_ERROR_STOP on
SET synchronous_commit = off;

INSERT INTO topics (name, description, category, sort_order, slug)
SELECT 'Load topic ' || n, fill.prose(n, 200), (ARRAY['EVENT', 'PROPHECY', 'PARABLE', 'THEME'])[1 + n % 4], n, 'load-topic-' || n
FROM generate_series(1, 196 - (SELECT count(*)::int FROM topics)) AS n;

INSERT INTO topic_translations (topic_id, language_code, translated_name, translated_description)
SELECT topic_id, 'uk', name, fill.other_script(description) FROM topics ORDER BY name LIMIT 176
ON CONFLICT DO NOTHING;

INSERT INTO topic_explanations (topic_id, type, explanation, language_code, "default")
SELECT t.topic_id, k.type, fill.prose(row_number() OVER (), k.size), l.code, false
FROM topics t
CROSS JOIN (VALUES ('summary', 3258), ('byline', 21893), ('detailed', 15442)) AS k(type, size)
CROSS JOIN (VALUES ('en-US'), ('uk')) AS l(code)
ON CONFLICT DO NOTHING;

INSERT INTO topic_references (topic_id, content)
SELECT t.topic_id, string_agg(
  format(E'## Part %s\n\n{verse:Genesis %s:%s-%s}\n\n%s\n\n{verse:1 John 4:%s}\n', i, 1 + (t.n + i) % 40, 1 + i, 4 + i, fill.prose(t.n * 7 + i, 150), 1 + (t.n + i) % 20),
  E'\n' ORDER BY i) || format(E'\n## Chapter\n\n{chapter:John %s}\n\n{chapter:Psalm 1-%s}\n', 1 + t.n % 21, 1 + t.n % 3)
FROM (SELECT topic_id, row_number() OVER (ORDER BY slug) AS n FROM topics) t
CROSS JOIN generate_series(1, 6) AS i
GROUP BY t.topic_id, t.n
ON CONFLICT DO NOTHING;

CREATE TEMP TABLE event AS
SELECT event_id, row_number() OVER (ORDER BY slug) AS n FROM jesus_events;

INSERT INTO jesus_event_explanations (event_id, type, content, language_code)
SELECT e.event_id, k.type, fill.prose(e.n * 5 + k.size, k.size), 'en-US'
FROM event e
CROSS JOIN (VALUES ('application', 772), ('compare', 1050), ('insights', 2024), ('overview', 1280)) AS k(type, size)
ON CONFLICT DO NOTHING;

INSERT INTO jesus_event_reveals (event_id, channel, content, sort_order)
SELECT e.event_id, k.channel, fill.prose(e.n * 3 + i, 60), i
FROM event e
CROSS JOIN unnest(ARRAY['SAYS_ABOUT_HIMSELF', 'DEMONSTRATES', 'OTHERS_SAY', 'NARRATOR_SAYS']) AS k(channel)
CROSS JOIN generate_series(1, 2) AS i
WHERE e.n <= 113;

INSERT INTO jesus_event_reactions (event_id, who, what, sort_order)
SELECT e.event_id, 'Person ' || i, fill.prose(e.n * 11 + i, 80), i
FROM event e CROSS JOIN generate_series(1, 6) AS i
WHERE e.n <= 130;

INSERT INTO jesus_event_people (event_id, person)
SELECT e.event_id, 'Person ' || i FROM event e CROSS JOIN generate_series(1, 2) AS i
ON CONFLICT DO NOTHING;
