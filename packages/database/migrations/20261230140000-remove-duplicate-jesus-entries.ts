import { type Kysely, sql } from "kysely";

import type Database from "../src/models/Database";

/**
 * Take the duplicate Jesus events out of the corpus.
 *
 * Each entry below told a scene that another entry already tells over the same
 * passage, e.g. "You must be born again" (John 3:1-21) next to "Nicodemus, by
 * night" (John 3:1-21). With no harmony key between them, each became its own
 * event, so Follow His Life, browse and search listed the same scene twice. The
 * earlier entry in LIFE_TIMELINE is kept. The seed data no longer has these
 * entries, but re-seeding never removes a row, so the database needs this.
 *
 * The 18 events are deactivated outright. Extraction has added facets to most
 * of them since they were seeded; those are handled one by one:
 *
 *  - Most repeat a facet the kept event already has, since both were
 *    extracted from the same verses: the words verbatim, the actions as the
 *    same act ("Stoops down" + "Writes on the ground" against "Stooped and
 *    wrote on the ground"). They are deactivated.
 *  - Six repeat a saying that another event already carries: the five
 *    "sinners… / what credit…" sayings from Luke 6:32-34 are on
 *    event-love-your-enemies, and John 10:10 is its own entry,
 *    i-came-that-they-may-have-life. They are deactivated too.
 *  - Five have no copy anywhere. They are moved to the kept event (MOVES).
 *
 * The kept event is found through the kept entry's facet, not by slug:
 * mary-magdalene-at-the-tomb lives inside event-resurrection-morning.
 *
 * Nothing is deleted. Every row `up` changes is recorded in
 * jesus_duplicate_removal_log, and `down` reverses exactly those rows, so it
 * cannot reactivate a facet that was already off for some other reason.
 */

/** Duplicate entry slug → the kept entry whose event absorbs it. */
const DUPLICATES: Record<string, string> = {
  "you-must-be-born-again": "nicodemus",
  "living-water": "the-samaritan-woman",
  "do-you-want-to-be-healed": "healing-at-bethesda",
  "the-widow-of-nain": "raising-the-widows-son-at-nain",
  "do-you-believe-that-i-am-able": "healing-two-blind-men",
  "let-your-light-shine": "salt-and-light",
  "give-to-the-one-who-asks": "teaching-on-retaliation",
  "which-proved-to-be-a-neighbour": "parable-of-the-good-samaritan",
  "where-are-the-nine": "cleansing-ten-lepers",
  "to-seek-and-save-the-lost": "zacchaeus",
  "go-and-sin-no-more": "forgiving-the-woman-caught-in-adultery",
  "the-good-shepherd-discourse": "parable-of-the-good-shepherd",
  "abide-in-me": "i-am-the-true-vine",
  "parable-of-the-vine-and-branches": "i-am-the-true-vine",
  "woman-why-are-you-weeping": "mary-magdalene-at-the-tomb",
  "do-you-love-me": "restoring-peter",
  "feed-my-sheep": "restoring-peter",
  "all-authority-has-been-given-to-me": "make-disciples-of-all-nations",
};

/**
 * Extracted facets with no copy on the kept event, or anywhere else, so they
 * move instead of switching off. Facet slug → the kept entry it moves to.
 */
const MOVES: Record<string, string> = {
  // John 3:10, the third of His three answers; nicodemus has the first two.
  "you-must-be-born-again-answers-nicodemus-a-third-time": "nicodemus",
  // John 4:13-14 and 4:1-2, which the-samaritan-woman's facets do not cover.
  "living-water-never-thirst-water-to-eternal-life": "the-samaritan-woman",
  "living-water-knew-pharisees-had-heard": "the-samaritan-woman",
  "living-water-did-not-baptize-personally": "the-samaritan-woman",
  // John 5:1.
  "do-you-want-to-be-healed-goes-up-to-jerusalem": "healing-at-bethesda",
};

const list = (values: string[]) => sql.join(values.map((v) => sql.lit(v)));

export async function up(db: Kysely<Database>): Promise<void> {
  const duplicates = list(Object.keys(DUPLICATES));

  await sql`
    CREATE TABLE jesus_duplicate_removal_log (
      kind text NOT NULL,
      row_id uuid NOT NULL,
      from_event_id uuid,
      collection_id uuid,
      sort_order integer
    )
  `.execute(db);

  // The events to retire: the one each duplicate entry's own facet sits on.
  await sql`
    CREATE TEMP TABLE duplicate_events ON COMMIT DROP AS
    SELECT DISTINCT f.event_id
      FROM jesus_facets f
      JOIN jesus_events e ON e.event_id = f.event_id
     WHERE f.slug IN (${duplicates}) AND e.is_active = true
  `.execute(db);

  // A kept event must never be one being retired.
  await sql`
    DO $$ BEGIN
      IF EXISTS (
        SELECT 1 FROM jesus_facets
         WHERE slug IN (${list(Object.values(DUPLICATES))})
           AND event_id IN (SELECT event_id FROM duplicate_events)
      ) THEN RAISE EXCEPTION 'a kept Jesus entry shares an event with a duplicate';
      END IF;
    END $$
  `.execute(db);

  // Move the facets that exist nowhere else onto the kept entry's event,
  // logging where each came from.
  for (const [facet, keep] of Object.entries(MOVES)) {
    await sql`
      INSERT INTO jesus_duplicate_removal_log (kind, row_id, from_event_id)
      SELECT 'move', facet_id, event_id
        FROM jesus_facets
       WHERE slug = ${facet}
         AND is_active = true
         AND event_id IN (SELECT event_id FROM duplicate_events)
         AND EXISTS (SELECT 1 FROM jesus_facets WHERE slug = ${keep})
    `.execute(db);
    await sql`
      UPDATE jesus_facets f
         SET event_id = k.event_id, updated_at = now()
        FROM jesus_facets k, jesus_duplicate_removal_log l
       WHERE k.slug = ${keep}
         AND l.kind = 'move'
         AND l.row_id = f.facet_id
         AND f.slug = ${facet}
    `.execute(db);
  }

  // Everything still active on the retired events goes, logged first.
  await sql`
    INSERT INTO jesus_duplicate_removal_log (kind, row_id, from_event_id)
    SELECT 'facet', facet_id, event_id
      FROM jesus_facets
     WHERE is_active = true
       AND event_id IN (SELECT event_id FROM duplicate_events)
  `.execute(db);
  await sql`
    UPDATE jesus_facets SET is_active = false, updated_at = now()
     WHERE facet_id IN (
       SELECT row_id FROM jesus_duplicate_removal_log WHERE kind = 'facet'
     )
  `.execute(db);

  await sql`
    INSERT INTO jesus_duplicate_removal_log (kind, row_id)
    SELECT 'event', event_id FROM duplicate_events
  `.execute(db);
  await sql`
    UPDATE jesus_events SET is_active = false, updated_at = now()
     WHERE event_id IN (SELECT event_id FROM duplicate_events)
  `.execute(db);

  await sql`
    INSERT INTO jesus_duplicate_removal_log (kind, row_id)
    SELECT 'entry', entry_id FROM jesus_entries
     WHERE slug IN (${duplicates}) AND is_active = true
  `.execute(db);
  await sql`
    UPDATE jesus_entries SET is_active = false, updated_at = now()
     WHERE entry_id IN (
       SELECT row_id FROM jesus_duplicate_removal_log WHERE kind = 'entry'
     )
  `.execute(db);

  // The Sermon on the Mount study listed "let-your-light-shine" by hand.
  await sql`
    INSERT INTO jesus_duplicate_removal_log (kind, row_id, collection_id, sort_order)
    SELECT 'membership', ce.entry_id, ce.collection_id, ce.sort_order
      FROM jesus_collection_entries ce
      JOIN jesus_entries en ON en.entry_id = ce.entry_id
     WHERE en.slug IN (${duplicates})
  `.execute(db);
  await sql`
    DELETE FROM jesus_collection_entries ce
     USING jesus_duplicate_removal_log l
     WHERE l.kind = 'membership'
       AND ce.entry_id = l.row_id
       AND ce.collection_id = l.collection_id
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    UPDATE jesus_facets f
       SET event_id = l.from_event_id, updated_at = now()
      FROM jesus_duplicate_removal_log l
     WHERE l.kind = 'move' AND l.row_id = f.facet_id
  `.execute(db);

  for (const [kind, table, id] of [
    ["entry", "jesus_entries", "entry_id"],
    ["event", "jesus_events", "event_id"],
    ["facet", "jesus_facets", "facet_id"],
  ] as const) {
    await sql`
      UPDATE ${sql.table(table)} SET is_active = true, updated_at = now()
       WHERE ${sql.ref(id)} IN (
         SELECT row_id FROM jesus_duplicate_removal_log WHERE kind = ${kind}
       )
    `.execute(db);
  }

  await sql`
    INSERT INTO jesus_collection_entries (collection_id, entry_id, sort_order)
    SELECT collection_id, row_id, sort_order
      FROM jesus_duplicate_removal_log
     WHERE kind = 'membership'
    ON CONFLICT DO NOTHING
  `.execute(db);

  await sql`DROP TABLE jesus_duplicate_removal_log`.execute(db);
}
