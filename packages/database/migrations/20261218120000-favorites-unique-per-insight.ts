import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`SET LOCAL lock_timeout = '5s'`.execute(db);
  await sql`CREATE UNIQUE INDEX idx_fav_user_chapter_insight ON favorites (user_id, chapter_id, COALESCE(insight_type, '')) WHERE type = 'chapter'`.execute(
    db,
  );
  await sql`DROP INDEX IF EXISTS idx_fav_user_chapter`.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  const { rows } = await sql<{
    count: string;
  }>`SELECT count(*)::text AS count FROM (SELECT 1 FROM favorites WHERE type = 'chapter' GROUP BY user_id, chapter_id HAVING count(*) > 1) AS shared`.execute(
    db,
  );
  const sharedChapters = Number(rows[0]?.count ?? 0);
  if (sharedChapters > 0)
    throw new Error(
      `favorites has ${sharedChapters} chapter(s) bookmarked more than once by one user (a chapter bookmark beside insight bookmarks), which the single per-chapter index refuses. Keep one bookmark per user and chapter, then rerun the down.`,
    );
  await sql`SET LOCAL lock_timeout = '5s'`.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_fav_user_chapter ON favorites (user_id, chapter_id) WHERE type = 'chapter'`.execute(
    db,
  );
  await sql`DROP INDEX idx_fav_user_chapter_insight`.execute(db);
}
