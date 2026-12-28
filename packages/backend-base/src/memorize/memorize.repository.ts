import type Database from "database/src/models/Database";
import type { Static } from "elysia";
import { type Transaction, sql } from "kysely";
import type { db } from "../shared/shared.plugin";
import {
  type MemorizeVerseSchema,
  VERSES_PER_ACCOUNT,
} from "./memorize.schema";

export type MemorizeVerse = Static<typeof MemorizeVerseSchema>;
type Counts = MemorizeVerse["right"];
type Trx = Transaction<Database>;
type Conn = Trx | ReturnType<db["getOrCreateConnection"]>;
/** A stored entry: the verse, and the id it was merged into if it was. */
type Stored = MemorizeVerse & { merged_into: string | null };

const METHODS = ["blanks", "rebuild", "letters", "write"] as const;
const LAST_BOOK = 66;
const LONGEST_BOOK = 150;
const MAX_PASSAGE = 3;
/** Removed verses are kept this long after the server learned of the removal,
 * so a device away that long still drops them. */
const TOMBSTONE_DAYS = 180;
/** At most this many removed entries are kept per account; the oldest go first. */
const TOMBSTONES_KEPT = 2000;
/** After correcting for the device's clock, a time still this far ahead is
 * counted as now, so no change can stay newer than every later one. */
const CLOCK_SLACK_MS = 5 * 60 * 1000;
/** A device clock within this of the server's is taken as right. */
const CLOCK_TOLERANCE_MS = 2 * 60 * 1000;

const counts = (value: unknown): Counts => {
  const raw = (value ?? {}) as Partial<Record<string, unknown>>;
  const pick = (method: string) =>
    typeof raw[method] === "number" && Number.isFinite(raw[method])
      ? Math.max(0, Math.trunc(raw[method] as number))
      : 0;
  return {
    blanks: pick("blanks"),
    rebuild: pick("rebuild"),
    letters: pick("letters"),
    write: pick("write"),
  };
};

const time = (iso: string) => new Date(iso).getTime();

const passageKey = (v: MemorizeVerse) =>
  `${v.version_key}|${v.book_id}|${v.chapter_number}|${v.verse_start}|${v.verse_end}`;

/** A real calendar day written YYYY-MM-DD (2026-02-30 is not one). */
const isDay = (day: string) => {
  const date = new Date(`${day}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === day &&
    date.getUTCFullYear() >= 1
  );
};

/** The same passage learned on two devices before they synced: one entry, the
 * newer change's place, the refresh schedule of a memorized copy, and no
 * practice count lost. */
export function merged(
  kept: MemorizeVerse,
  other: MemorizeVerse,
): MemorizeVerse {
  const newer = time(other.updated_at) > time(kept.updated_at) ? other : kept;
  const older = newer === other ? kept : other;
  const memorized = [newer, older].find((v) => v.memorized_at !== null);
  const firstMemorized = [kept.memorized_at, other.memorized_at]
    .filter((at): at is string => at !== null)
    .sort((a, b) => time(a) - time(b))[0];
  return {
    ...newer,
    id: kept.id,
    step: Math.max(kept.step, other.step),
    right: Object.fromEntries(
      METHODS.map((m) => [m, Math.max(kept.right[m], other.right[m])]),
    ) as Counts,
    memorized_at: firstMemorized ?? null,
    refresh_stage: memorized ? memorized.refresh_stage : newer.refresh_stage,
    next_refresh: memorized ? memorized.next_refresh : newer.next_refresh,
    created_at:
      time(other.created_at) < time(kept.created_at)
        ? other.created_at
        : kept.created_at,
    updated_at: newer.updated_at,
    deleted_at: null,
  };
}

export class MemorizeRepository {
  constructor(
    private readonly db: db,
    private readonly limit = VERSES_PER_ACCOUNT,
  ) {}

  private select(conn: Conn) {
    return conn
      .selectFrom("user_memorize_verses")
      .select([
        "id",
        "version_key",
        "book_id",
        "chapter_number",
        "verse_start",
        "verse_end",
        "main_start",
        "main_end",
        "step",
        "right_counts",
        "miss_counts",
        "memorized_at",
        "refresh_stage",
        "created_at",
        "updated_at",
        "deleted_at",
        "merged_into",
        sql<string | null>`to_char(next_refresh, 'YYYY-MM-DD')`.as(
          "next_refresh_day",
        ),
      ]);
  }

  private static toStored(
    row: Awaited<
      ReturnType<
        ReturnType<MemorizeRepository["select"]>["executeTakeFirstOrThrow"]
      >
    >,
  ): Stored {
    const iso = (d: Date | string | null) =>
      d === null ? null : new Date(d).toISOString();
    return {
      id: row.id,
      version_key: row.version_key,
      book_id: row.book_id,
      chapter_number: row.chapter_number,
      verse_start: row.verse_start,
      verse_end: row.verse_end,
      main_start: row.main_start,
      main_end: row.main_end,
      step: row.step,
      right: counts(row.right_counts),
      misses: counts(row.miss_counts),
      memorized_at: iso(row.memorized_at),
      refresh_stage: row.refresh_stage,
      next_refresh: row.next_refresh_day,
      created_at: iso(row.created_at) as string,
      updated_at: iso(row.updated_at) as string,
      deleted_at: iso(row.deleted_at),
      merged_into: row.merged_into,
    };
  }

  private static toVerse({ merged_into: _m, ...verse }: Stored): MemorizeVerse {
    return verse;
  }

  async list(userId: string): Promise<MemorizeVerse[]> {
    const rows = await this.select(this.db.getOrCreateConnection())
      .where("user_id", "=", userId)
      .where((eb) =>
        eb.or([
          eb("deleted_at", "is", null),
          eb(
            "saved_at",
            ">",
            sql<Date>`now() - make_interval(days => ${TOMBSTONE_DAYS})`,
          ),
        ]),
      )
      .orderBy("created_at", "desc")
      .orderBy("id")
      .execute();
    return rows.map((row) =>
      MemorizeRepository.toVerse(MemorizeRepository.toStored(row)),
    );
  }

  private static values(userId: string, verse: Stored) {
    return {
      user_id: userId,
      id: verse.id,
      version_key: verse.version_key,
      book_id: verse.book_id,
      chapter_number: verse.chapter_number,
      verse_start: verse.verse_start,
      verse_end: verse.verse_end,
      main_start: verse.main_start ?? null,
      main_end: verse.main_end ?? null,
      step: verse.step,
      right_counts: JSON.stringify(verse.right),
      miss_counts: JSON.stringify(verse.misses),
      memorized_at: verse.memorized_at,
      refresh_stage: verse.refresh_stage,
      next_refresh: verse.next_refresh,
      created_at: verse.created_at,
      updated_at: verse.updated_at,
      deleted_at: verse.deleted_at,
      merged_into: verse.merged_into,
      saved_at: sql<Date>`now()`,
    };
  }

  /** The last verse number of each chapter asked about, in any version. */
  private async lastVerses(
    verses: MemorizeVerse[],
  ): Promise<Map<string, number>> {
    const wanted = verses.filter(
      (v) =>
        v.book_id >= 1 &&
        v.book_id <= LAST_BOOK &&
        v.chapter_number >= 1 &&
        v.chapter_number <= LONGEST_BOOK,
    );
    if (wanted.length === 0) return new Map();
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("chapters as c")
      .innerJoin("verses as v", "v.chapter_id", "c.chapter_id")
      .select((eb) => [
        "c.book_id",
        "c.chapter_number",
        eb.fn.max("v.verse_number").as("last"),
      ])
      .where((eb) =>
        eb.or(
          wanted.map((v) =>
            eb.and([
              eb("c.book_id", "=", v.book_id),
              eb("c.chapter_number", "=", v.chapter_number),
            ]),
          ),
        ),
      )
      .groupBy(["c.book_id", "c.chapter_number"])
      .execute();
    return new Map(
      rows.map((r) => [`${r.book_id}:${r.chapter_number}`, Number(r.last)]),
    );
  }

  private async knownVersions(verses: MemorizeVerse[]): Promise<Set<string>> {
    const keys = [...new Set(verses.map((v) => v.version_key))];
    if (keys.length === 0) return new Set();
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("bible_versions")
      .select("version_key")
      .where("version_key", "in", keys)
      .execute();
    return new Set(rows.map((r) => r.version_key));
  }

  /** Why a verse can't be saved, or null. Versions and chapters come from the database. */
  private static reasonToRefuse(
    verse: MemorizeVerse,
    versions: Set<string>,
    lastVerse: Map<string, number>,
  ): string | null {
    if (!versions.has(verse.version_key)) return "no such Bible version";
    const last = lastVerse.get(`${verse.book_id}:${verse.chapter_number}`);
    if (last === undefined) return "no such chapter";
    if (verse.verse_end < verse.verse_start)
      return "verse_end is before verse_start";
    if (verse.verse_end - verse.verse_start + 1 > MAX_PASSAGE)
      return `a passage is at most ${MAX_PASSAGE} verses`;
    if (verse.verse_end > last) return "no such verse";
    const mainStart = verse.main_start ?? null;
    const mainEnd = verse.main_end ?? null;
    if ((mainStart === null) !== (mainEnd === null))
      return "main_start and main_end go together";
    if (mainStart !== null && mainEnd !== null) {
      if (mainEnd < mainStart) return "main_end is before main_start";
      if (mainEnd - mainStart + 1 > MAX_PASSAGE)
        return `a passage is at most ${MAX_PASSAGE} verses`;
      if (mainEnd > last) return "no such verse";
    }
    const times = [
      verse.created_at,
      verse.updated_at,
      verse.deleted_at,
      verse.memorized_at,
    ];
    if (
      times.some(
        (at) =>
          at !== null &&
          (Number.isNaN(time(at)) || new Date(at).getUTCFullYear() < 1),
      )
    )
      return "not a date";
    if (verse.next_refresh !== null && !isDay(verse.next_refresh))
      return "not a date";
    return null;
  }

  /**
   * Saves what a device changed. `deviceTime` is the device's clock when it
   * sent the request: every time in the request is moved by its difference to
   * the server's clock, so a device whose clock is wrong neither beats newer
   * changes nor loses to older ones.
   */
  async sync(userId: string, incoming: MemorizeVerse[], deviceTime: string) {
    const now = Date.now();
    const sentAt = time(deviceTime);
    // A difference this small is the request's own travel time, not a wrong clock.
    const skew = Number.isNaN(sentAt) ? 0 : now - sentAt;
    const offset = Math.abs(skew) < CLOCK_TOLERANCE_MS ? 0 : skew;
    const shift = (iso: string | null) => {
      if (iso === null || Number.isNaN(time(iso))) return iso;
      const moved = time(iso) + offset;
      return new Date(moved > now + CLOCK_SLACK_MS ? now : moved).toISOString();
    };

    const renamed: { from: string; to: string }[] = [];
    const rejected: { id: string; reason: string }[] = [];
    const [versions, lastVerse] = await Promise.all([
      this.knownVersions(incoming),
      this.lastVerses(incoming),
    ]);

    await this.db
      .getOrCreateConnection()
      .transaction()
      .execute(async (trx) => {
        // One sync per account at a time: two devices at once must not both
        // add the same passage or both pass the list limit.
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`memorize:${userId}`}))`.execute(
          trx,
        );
        const rows = await this.select(trx)
          .where("user_id", "=", userId)
          .execute();
        const byId = new Map<string, Stored>();
        const livePassage = new Map<string, string>();
        for (const row of rows) {
          const stored = MemorizeRepository.toStored(row);
          byId.set(stored.id, stored);
          if (stored.deleted_at === null)
            livePassage.set(passageKey(stored), stored.id);
        }
        const changed = new Map<string, Stored>();
        const put = (entry: Stored) => {
          const before = byId.get(entry.id);
          if (before && before.deleted_at === null)
            livePassage.delete(passageKey(before));
          if (entry.deleted_at === null)
            livePassage.set(passageKey(entry), entry.id);
          byId.set(entry.id, entry);
          changed.set(entry.id, entry);
        };

        for (const sent of incoming) {
          const reason = MemorizeRepository.reasonToRefuse(
            sent,
            versions,
            lastVerse,
          );
          if (reason) {
            rejected.push({ id: sent.id, reason });
            continue;
          }
          const sentId = sent.id;
          // A device that missed a merge still sends the old id. Follow it to
          // the verse it was merged into, but only for the same passage: an
          // old id may since have been grown into another passage.
          let own = byId.get(sentId);
          for (let hops = 0; own?.merged_into && hops < 5; hops++) {
            const target = byId.get(own.merged_into);
            if (!target) break;
            if (passageKey(target) !== passageKey(sent)) break;
            own = target;
          }
          const followed = own !== undefined && own.id !== sentId;

          // Times the device made now are moved by its clock's difference;
          // times it only passes back (when the verse was added or memorized,
          // as the server told it) are already the server's and stay.
          const verse: MemorizeVerse = {
            ...sent,
            id: own?.id ?? sentId,
            // A device from before main was kept sends none: the stored one stays.
            main_start:
              sent.main_start === undefined
                ? own?.main_start ?? null
                : sent.main_start,
            main_end:
              sent.main_end === undefined
                ? own?.main_end ?? null
                : sent.main_end,
            right: counts(sent.right),
            misses: counts(sent.misses),
            created_at: own
              ? own.created_at
              : (shift(sent.created_at) as string),
            updated_at: shift(sent.updated_at) as string,
            deleted_at: shift(sent.deleted_at),
            memorized_at:
              own && sent.memorized_at === own.memorized_at
                ? own.memorized_at
                : shift(sent.memorized_at),
          };

          // The id this change ends up under, told back to a device that sent another.
          const answer = (to: string) => {
            if (to !== sentId) renamed.push({ from: sentId, to });
          };

          if (followed && own && own.deleted_at === null) {
            answer(own.id);
            if (verse.deleted_at === null) {
              // Practice done under the old id joins the verse, whichever is newer.
              put({ ...merged(own, verse), merged_into: null });
            } else if (time(verse.updated_at) > time(own.updated_at)) {
              put({
                ...own,
                updated_at: verse.updated_at,
                deleted_at: verse.deleted_at,
                merged_into: null,
              });
            }
            continue;
          }
          // A removed target goes through the rules below like any verse: an
          // older change is ignored, a passage added again since merges into
          // that entry, and the list limit applies.

          if (own && time(verse.updated_at) <= time(own.updated_at)) {
            if (followed) answer(own.id);
            continue; // an older change
          }

          if (verse.deleted_at !== null) {
            // Never saved before: nothing on another device to remove.
            if (own) {
              put({ ...verse, merged_into: null });
              answer(own.id);
            }
            continue;
          }

          const twinId = livePassage.get(passageKey(verse));
          const twin =
            twinId && twinId !== verse.id ? byId.get(twinId) : undefined;
          if (twin) {
            put({ ...merged(twin, verse), merged_into: null });
            // Remember where this id went, for a device that misses the answer.
            put({
              ...(own ?? verse),
              updated_at: verse.updated_at,
              deleted_at: verse.updated_at,
              merged_into: twin.id,
            });
            answer(twin.id);
            continue;
          }

          const becomesLive = !own || own.deleted_at !== null;
          if (becomesLive && livePassage.size >= this.limit) {
            rejected.push({
              id: sentId,
              reason: `the list is full (${this.limit} verses)`,
            });
            continue;
          }
          put({ ...verse, merged_into: null });
          answer(verse.id);
        }

        // The changed entries are replaced in two statements: removed, then
        // inserted together. The merge above leaves at most one live entry per
        // passage, so the insert can't meet itself on the unique index whatever
        // the order of its rows.
        const writes = [...changed.values()];
        if (writes.length > 0) {
          await trx
            .deleteFrom("user_memorize_verses")
            .where("user_id", "=", userId)
            .where(
              "id",
              "in",
              writes.map((entry) => entry.id),
            )
            .execute();
          await trx
            .insertInto("user_memorize_verses")
            .values(
              writes.map((entry) => MemorizeRepository.values(userId, entry)),
            )
            .execute();
        }

        const old = sql<Date>`now() - make_interval(days => ${TOMBSTONE_DAYS})`;
        await trx
          .deleteFrom("user_memorize_verses")
          .where("user_id", "=", userId)
          .where("deleted_at", "is not", null)
          .where((eb) =>
            eb.or([
              eb("saved_at", "<", old),
              eb(
                "id",
                "not in",
                eb
                  .selectFrom("user_memorize_verses")
                  .select("id")
                  .where("user_id", "=", userId)
                  .where("deleted_at", "is not", null)
                  .orderBy("saved_at", "desc")
                  .limit(TOMBSTONES_KEPT),
              ),
            ]),
          )
          .execute();
      });

    return { verses: await this.list(userId), renamed, rejected };
  }
}
