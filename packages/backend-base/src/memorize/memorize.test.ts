import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Elysia } from "elysia";

import authPlugin from "../auth/auth.plugin";
import { createTestUser } from "../shared/test-helpers";
import Backend from "./memorize.plugin";
import {
  MemorizeRepository,
  type MemorizeVerse,
  merged,
} from "./memorize.repository";

type TestUser = Awaited<ReturnType<typeof createTestUser>>;
type SyncAnswer = {
  verses: MemorizeVerse[];
  renamed: { from: string; to: string }[];
  rejected: { id: string; reason: string }[];
};

const plugin = new Elysia().use(Backend).use(authPlugin);
const conn = () => Backend.store.db.getOrCreateConnection();
let other: TestUser;
let version: string;

const request = (
  method: "GET" | "POST",
  path: string,
  user: TestUser | null,
  body?: unknown,
) => {
  const headers: Record<string, string> = {};
  if (user) headers.authorization = `Bearer ${user.accessToken}`;
  if (body) headers["content-type"] = "application/json";
  return plugin.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    }),
  );
};

const sync = async (
  user: TestUser,
  verses: MemorizeVerse[],
  deviceTime = new Date(),
) => {
  const response = await request("POST", "/memorize/sync", user, {
    device_time: deviceTime.toISOString(),
    verses,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as SyncAnswer;
};

const list = async (user: TestUser) => {
  const response = await request("GET", "/memorize", user);
  expect(response.status).toBe(200);
  return ((await response.json()) as { verses: MemorizeVerse[] }).verses;
};

const live = (verses: MemorizeVerse[]) =>
  verses.filter((v) => v.deleted_at === null);

let n = 0;
/** A fresh John 3 verse each call (John 3 has 36 verses). */
const verse = (changes: Partial<MemorizeVerse> = {}): MemorizeVerse => {
  n += 1;
  const at = new Date(Date.now() - 60_000).toISOString();
  const number = ((n - 1) % 30) + 1;
  return {
    id: `test-${Date.now().toString(36)}-${n}`,
    version_key: version,
    book_id: 43,
    chapter_number: 3,
    verse_start: number,
    verse_end: number,
    main_start: null,
    main_end: null,
    step: 0,
    right: { blanks: 0, rebuild: 0, letters: 0, write: 0 },
    misses: { blanks: 0, rebuild: 0, letters: 0, write: 0 },
    memorized_at: null,
    refresh_stage: 0,
    next_refresh: null,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    ...changes,
  };
};

const later = (iso: string, ms = 1000) =>
  new Date(new Date(iso).getTime() + ms).toISOString();

const freshUser = () => createTestUser();

describe("memorize list kept with the account", () => {
  beforeAll(async () => {
    other = await createTestUser();
    const row = await conn()
      .selectFrom("bible_versions")
      .select("version_key")
      .orderBy("version_key")
      .executeTakeFirstOrThrow();
    version = row.version_key;
  });

  afterAll(() => {
    Backend.store.db.closeConnection();
    Backend.store.cache.disconnect();
  });

  it("refuses a signed-out reader on both routes", async () => {
    expect((await request("GET", "/memorize", null)).status).toBe(401);
    expect(
      (
        await request("POST", "/memorize/sync", null, {
          device_time: new Date().toISOString(),
          verses: [],
        })
      ).status,
    ).toBe(401);
  });

  it("starts empty, keeps what a device sends, and shows it to that account only", async () => {
    const user = await freshUser();
    expect(await list(user)).toEqual([]);
    const sent = verse({
      step: 2,
      right: { blanks: 3, rebuild: 1, letters: 0, write: 0 },
      misses: { blanks: 0, rebuild: 0, letters: 1, write: 0 },
    });
    const answer = await sync(user, [sent]);
    expect(answer.rejected).toEqual([]);
    expect(answer.renamed).toEqual([]);
    expect(answer.verses).toEqual([sent]);
    expect(await list(user)).toEqual([sent]);
    expect(await list(other)).toEqual([]);
  });

  it("keeps the newer change to a verse and ignores an older one", async () => {
    const reader = await freshUser();
    const first = verse();
    await sync(reader, [first]);
    const newer = {
      ...first,
      step: 4,
      memorized_at: later(first.updated_at),
      next_refresh: "2027-01-05",
      refresh_stage: 1,
      updated_at: later(first.updated_at, 2000),
    };
    await sync(reader, [newer]);
    const stale = { ...first, step: 1, updated_at: later(first.updated_at) };
    const answer = await sync(reader, [stale]);
    expect(answer.verses.find((v) => v.id === first.id)).toEqual(newer);
  });

  it("passes a removal on, forgets the removal of a verse it never had, and brings a verse back on a newer change", async () => {
    const reader = await freshUser();
    const kept = verse();
    await sync(reader, [kept]);
    const removed = {
      ...kept,
      deleted_at: later(kept.updated_at),
      updated_at: later(kept.updated_at),
    };
    const neverSaved = verse({
      deleted_at: new Date(Date.now() - 1000).toISOString(),
    });
    const answer = await sync(reader, [removed, neverSaved]);
    expect(answer.verses.find((v) => v.id === kept.id)?.deleted_at).toBe(
      removed.deleted_at,
    );
    expect(answer.verses.some((v) => v.id === neverSaved.id)).toBe(false);

    const back = {
      ...kept,
      step: 1,
      deleted_at: null,
      updated_at: later(removed.updated_at),
    };
    const again = await sync(reader, [back]);
    expect(again.verses.find((v) => v.id === kept.id)).toMatchObject({
      deleted_at: null,
      step: 1,
    });
  });

  it("merges a passage added on two devices into one entry and says which id to keep", async () => {
    const user = await freshUser();
    const ref = {
      book_id: 19,
      chapter_number: 23,
      verse_start: 1,
      verse_end: 1,
    };
    const onPhone = verse({
      ...ref,
      step: 1,
      right: { blanks: 4, rebuild: 0, letters: 0, write: 0 },
    });
    await sync(user, [onPhone]);
    const onWeb = {
      ...verse(ref),
      step: 2,
      right: { blanks: 1, rebuild: 2, letters: 0, write: 0 },
      updated_at: later(onPhone.updated_at),
    };
    const answer = await sync(user, [onWeb]);
    expect(answer.renamed).toEqual([{ from: onWeb.id, to: onPhone.id }]);
    expect(live(answer.verses)).toHaveLength(1);
    expect(live(answer.verses)[0]).toMatchObject({
      id: onPhone.id,
      step: 2,
      right: { blanks: 4, rebuild: 2, letters: 0, write: 0 },
    });
  });

  it("keeps the refresh schedule of a memorized copy when a fresh copy is merged in", async () => {
    const memorizedCopy = verse({
      step: 4,
      memorized_at: "2026-12-01T10:00:00.000Z",
      refresh_stage: 2,
      next_refresh: "2027-01-10",
      right: { blanks: 2, rebuild: 2, letters: 2, write: 1 },
    });
    const freshCopy = {
      ...verse(),
      id: "fresh",
      updated_at: later(memorizedCopy.updated_at),
    };
    for (const [kept, incoming] of [
      [memorizedCopy, freshCopy],
      [freshCopy, memorizedCopy],
    ]) {
      expect(merged(kept, incoming)).toMatchObject({
        step: 4,
        memorized_at: "2026-12-01T10:00:00.000Z",
        refresh_stage: 2,
        next_refresh: "2027-01-10",
        right: { blanks: 2, rebuild: 2, letters: 2, write: 1 },
      });
    }
  });

  it("keeps the stored copy's place when the merged-in copy is the older one", async () => {
    const user = await freshUser();
    const ref = {
      book_id: 19,
      chapter_number: 23,
      verse_start: 2,
      verse_end: 2,
    };
    const stored = verse({
      ...ref,
      step: 3,
      misses: { blanks: 0, rebuild: 0, letters: 1, write: 0 },
    });
    await sync(user, [stored]);
    const olderElsewhere = {
      ...verse(ref),
      step: 1,
      right: { blanks: 7, rebuild: 0, letters: 0, write: 0 },
      updated_at: new Date(
        new Date(stored.updated_at).getTime() - 5000,
      ).toISOString(),
    };
    const answer = await sync(user, [olderElsewhere]);
    expect(live(answer.verses)[0]).toMatchObject({
      id: stored.id,
      step: 3,
      misses: stored.misses,
      right: { blanks: 7, rebuild: 0, letters: 0, write: 0 },
    });
  });

  it("merges a verse grown into a passage the account already has under another id", async () => {
    const user = await freshUser();
    const passage = verse({
      book_id: 19,
      chapter_number: 23,
      verse_start: 1,
      verse_end: 2,
      step: 2,
    });
    const single = verse({
      book_id: 19,
      chapter_number: 23,
      verse_start: 1,
      verse_end: 1,
    });
    await sync(user, [passage, single]);
    const grown = {
      ...single,
      verse_end: 2,
      updated_at: later(single.updated_at),
    };
    const answer = await sync(user, [grown]);
    expect(answer.renamed).toEqual([{ from: single.id, to: passage.id }]);
    expect(live(answer.verses).map((v) => v.id)).toEqual([passage.id]);
  });

  it("still reaches the merged verse through the old id when a device missed the answer", async () => {
    const user = await freshUser();
    const ref = {
      book_id: 19,
      chapter_number: 23,
      verse_start: 3,
      verse_end: 3,
    };
    const first = verse(ref);
    await sync(user, [first]);
    const second = { ...verse(ref), updated_at: later(first.updated_at) };
    await sync(user, [second]); // its answer is "lost": the device keeps using second.id
    const removal = {
      ...second,
      deleted_at: later(second.updated_at),
      updated_at: later(second.updated_at),
    };
    const answer = await sync(user, [removal]);
    expect(answer.renamed).toEqual([{ from: second.id, to: first.id }]);
    expect(live(answer.verses)).toEqual([]);
  });

  it("adds practice sent under an old id to the merged verse", async () => {
    const user = await freshUser();
    const ref = {
      book_id: 19,
      chapter_number: 23,
      verse_start: 5,
      verse_end: 5,
    };
    const memorizedOne = verse({
      ...ref,
      step: 4,
      memorized_at: new Date(Date.now() - 120_000).toISOString(),
      refresh_stage: 1,
      next_refresh: "2027-02-01",
      right: { blanks: 3, rebuild: 3, letters: 3, write: 9 },
    });
    await sync(user, [memorizedOne]);
    const elsewhere = {
      ...verse(ref),
      updated_at: later(memorizedOne.updated_at),
    };
    await sync(user, [elsewhere]); // merged; the answer is "lost"
    const practised = {
      ...elsewhere,
      step: 1,
      right: { blanks: 1, rebuild: 0, letters: 0, write: 0 },
      updated_at: later(elsewhere.updated_at),
    };
    const answer = await sync(user, [practised]);
    expect(answer.renamed).toEqual([
      { from: elsewhere.id, to: memorizedOne.id },
    ]);
    expect(live(answer.verses)).toHaveLength(1);
    expect(live(answer.verses)[0]).toMatchObject({
      id: memorizedOne.id,
      step: 4,
      memorized_at: memorizedOne.memorized_at,
      next_refresh: "2027-02-01",
      right: { blanks: 3, rebuild: 3, letters: 3, write: 9 },
    });
  });

  it("keeps a verse removed after practice that was sent later under an old id", async () => {
    const user = await freshUser();
    const ref = {
      book_id: 19,
      chapter_number: 23,
      verse_start: 6,
      verse_end: 6,
    };
    const a1 = verse(ref);
    await sync(user, [a1]);
    const b1 = { ...verse(ref), updated_at: later(a1.updated_at) };
    await sync(user, [b1]); // merged into a1; this device never hears
    const practisedAt = later(b1.updated_at, 1000);
    const removedAt = later(b1.updated_at, 2000);
    await sync(user, [{ ...a1, deleted_at: removedAt, updated_at: removedAt }]);
    const answer = await sync(user, [
      { ...b1, step: 1, updated_at: practisedAt },
    ]);
    expect(live(answer.verses)).toEqual([]);
  });

  it("brings a removed verse back when practice under an old id came after the removal", async () => {
    const user = await freshUser();
    const ref = {
      book_id: 19,
      chapter_number: 119,
      verse_start: 7,
      verse_end: 7,
    };
    const a1 = verse(ref);
    await sync(user, [a1]);
    const b1 = { ...verse(ref), updated_at: later(a1.updated_at) };
    await sync(user, [b1]);
    const removedAt = later(b1.updated_at, 1000);
    await sync(user, [{ ...a1, deleted_at: removedAt, updated_at: removedAt }]);
    const answer = await sync(user, [
      { ...b1, step: 1, updated_at: later(removedAt) },
    ]);
    expect(answer.renamed).toEqual([{ from: b1.id, to: a1.id }]);
    expect(live(answer.verses)).toMatchObject([{ id: a1.id, step: 1 }]);
  });

  it("merges practice under an old id into the passage added again after a removal", async () => {
    const user = await freshUser();
    const ref = {
      book_id: 19,
      chapter_number: 119,
      verse_start: 8,
      verse_end: 8,
    };
    const a1 = verse(ref);
    await sync(user, [a1]);
    const b1 = { ...verse(ref), updated_at: later(a1.updated_at) };
    await sync(user, [b1]);
    const removedAt = later(b1.updated_at, 1000);
    await sync(user, [{ ...a1, deleted_at: removedAt, updated_at: removedAt }]);
    const c1 = {
      ...verse(ref),
      step: 2,
      created_at: later(removedAt),
      updated_at: later(removedAt),
    };
    await sync(user, [c1]);
    const answer = await sync(user, [
      {
        ...b1,
        step: 1,
        right: { blanks: 5, rebuild: 0, letters: 0, write: 0 },
        updated_at: later(c1.updated_at),
      },
    ]);
    expect(answer.renamed).toEqual([{ from: b1.id, to: c1.id }]);
    expect(live(answer.verses)).toMatchObject([
      { id: c1.id, step: 2, right: { blanks: 5 } },
    ]);
  });

  it("never lets an old id change a different passage", async () => {
    const user = await freshUser();
    const passage = verse({
      book_id: 19,
      chapter_number: 23,
      verse_start: 1,
      verse_end: 2,
      step: 3,
    });
    const single = verse({
      book_id: 19,
      chapter_number: 23,
      verse_start: 1,
      verse_end: 1,
    });
    await sync(user, [passage, single]);
    const grown = {
      ...single,
      verse_end: 2,
      updated_at: later(single.updated_at),
    };
    await sync(user, [grown]); // single's id now points at the passage
    const removalOfTheOldVerse = {
      ...single,
      deleted_at: later(grown.updated_at),
      updated_at: later(grown.updated_at),
    };
    const answer = await sync(user, [removalOfTheOldVerse]);
    expect(live(answer.verses)).toMatchObject([
      { id: passage.id, verse_end: 2, step: 3 },
    ]);
  });

  it("keeps the verses a card began with, and keeps them when an app from before sends none", async () => {
    const reader = await freshUser();
    // Verse 5 first, then verse 4 added before it
    const card = verse({
      verse_start: 4,
      verse_end: 5,
      main_start: 5,
      main_end: 5,
    });
    expect((await sync(reader, [card])).verses).toEqual([card]);
    const {
      main_start: _s,
      main_end: _e,
      ...older
    } = {
      ...card,
      step: 1,
      updated_at: later(card.updated_at),
    };
    const answer = await sync(reader, [older as MemorizeVerse]);
    expect(answer.rejected).toEqual([]);
    expect(answer.verses).toEqual([{ ...older, main_start: 5, main_end: 5 }]);
  });

  it("refuses first verses that are not a passage", async () => {
    const reader = await freshUser();
    const half = verse({ main_start: 3, main_end: null });
    const backwards = verse({
      verse_start: 6,
      verse_end: 6,
      main_start: 6,
      main_end: 5,
    });
    const tooLong = verse({ main_start: 1, main_end: 4 });
    const pastTheEnd = verse({ main_start: 199, main_end: 199 });
    const answer = await sync(reader, [half, backwards, tooLong, pastTheEnd]);
    expect(answer.rejected).toEqual([
      { id: half.id, reason: "main_start and main_end go together" },
      { id: backwards.id, reason: "main_end is before main_start" },
      { id: tooLong.id, reason: "a passage is at most 3 verses" },
      { id: pastTheEnd.id, reason: "no such verse" },
    ]);
  });

  it("refuses what is not a verse and saves the rest of the request", async () => {
    const reader = await freshUser();
    const good = verse();
    const noVersion = verse({ version_key: "NOPE-0000" });
    const noChapter = verse({ book_id: 19, chapter_number: 151 });
    const tooLong = verse({ verse_start: 1, verse_end: 4 });
    const backwards = verse({ verse_start: 5, verse_end: 3 });
    const pastTheEnd = verse({ verse_start: 199, verse_end: 199 });
    const notADay = verse({ next_refresh: "2026-02-30" });
    const yearZero = verse({ next_refresh: "0000-01-01" });
    const answer = await sync(reader, [
      good,
      noVersion,
      noChapter,
      tooLong,
      backwards,
      pastTheEnd,
      notADay,
      yearZero,
    ]);
    expect(answer.rejected).toEqual([
      { id: noVersion.id, reason: "no such Bible version" },
      { id: noChapter.id, reason: "no such chapter" },
      { id: tooLong.id, reason: "a passage is at most 3 verses" },
      { id: backwards.id, reason: "verse_end is before verse_start" },
      { id: pastTheEnd.id, reason: "no such verse" },
      { id: notADay.id, reason: "not a date" },
      { id: yearZero.id, reason: "not a date" },
    ]);
    expect(answer.verses.some((v) => v.id === good.id)).toBe(true);
  });

  it("moves a device's times by its clock's difference, so a fast clock wins nothing", async () => {
    const user = await freshUser();
    const dayMs = 86_400_000;
    const fastNow = new Date(Date.now() + dayMs);
    // A device a day ahead adds a verse ...
    const added = verse({
      created_at: fastNow.toISOString(),
      updated_at: fastNow.toISOString(),
    });
    const first = await sync(user, [added], fastNow);
    const saved = first.verses.find((v) => v.id === added.id);
    expect(
      Math.abs(new Date(saved?.updated_at ?? 0).getTime() - Date.now()),
    ).toBeLessThan(60_000);
    // ... another device then changes it with a correct clock ...
    const fix = {
      ...added,
      created_at: saved?.created_at ?? added.created_at,
      step: 3,
      updated_at: new Date().toISOString(),
    };
    await sync(user, [fix]);
    // ... and a resend of the first change, later, does not undo that.
    const resend = await sync(
      user,
      [added],
      new Date(Date.now() + dayMs + 5000),
    );
    expect(resend.verses.find((v) => v.id === added.id)?.step).toBe(3);
  });

  it("lets a device with a slow clock change a verse after another device did", async () => {
    const user = await freshUser();
    const dayMs = 86_400_000;
    const added = verse();
    await sync(user, [added]);
    const slowNow = new Date(Date.now() - dayMs);
    const edit = { ...added, step: 2, updated_at: slowNow.toISOString() };
    const answer = await sync(user, [edit], slowNow);
    expect(answer.verses.find((v) => v.id === added.id)?.step).toBe(2);
  });

  it("does not move dates the server gave a device with a wrong clock", async () => {
    const user = await freshUser();
    const hourMs = 3_600_000;
    const added = verse({
      step: 4,
      memorized_at: new Date(Date.now() - 120_000).toISOString(),
    });
    const first = (await sync(user, [added])).verses.find(
      (v) => v.id === added.id,
    );
    let copy = first as MemorizeVerse;
    for (let day = 1; day <= 3; day++) {
      const deviceNow = new Date(Date.now() + hourMs);
      const answer = await sync(
        user,
        [
          {
            ...copy,
            misses: { ...copy.misses, write: day },
            updated_at: deviceNow.toISOString(),
          },
        ],
        deviceNow,
      );
      copy = answer.verses.find((v) => v.id === added.id) as MemorizeVerse;
    }
    expect(copy.created_at).toBe(first?.created_at as string);
    expect(copy.memorized_at).toBe(first?.memorized_at as string | null);
    expect(copy.misses.write).toBe(3);
  });

  it("refuses a malformed request whole", async () => {
    const reader = await freshUser();
    const response = await request("POST", "/memorize/sync", reader, {
      device_time: new Date().toISOString(),
      verses: [{ ...verse(), step: 9 }],
    });
    expect(response.status).toBe(422);
    const huge = await request("POST", "/memorize/sync", reader, {
      device_time: new Date().toISOString(),
      verses: [verse({ verse_start: 3_000_000_000, verse_end: 3_000_000_000 })],
    });
    expect(huge.status).toBe(422);
  });

  it("stops adding at the list limit, and keeps changing what is already there", async () => {
    const user = await freshUser();
    const small = new MemorizeRepository(Backend.store.db, 2);
    const [a, b, c] = [verse(), verse(), verse()];
    const answer = await small.sync(
      user.userId,
      [a, b, c],
      new Date().toISOString(),
    );
    expect(answer.rejected).toEqual([
      { id: c.id, reason: "the list is full (2 verses)" },
    ]);
    const changed = await small.sync(
      user.userId,
      [{ ...a, step: 2, updated_at: later(a.updated_at) }],
      new Date().toISOString(),
    );
    expect(changed.verses.find((v) => v.id === a.id)?.step).toBe(2);
  });

  it("lets two syncs at once add the same passage only once", async () => {
    const user = await freshUser();
    const ref = {
      book_id: 19,
      chapter_number: 23,
      verse_start: 4,
      verse_end: 4,
    };
    const [x, y] = [verse(ref), verse(ref)];
    await Promise.all([sync(user, [x]), sync(user, [y])]);
    expect(live(await list(user))).toHaveLength(1);
  });

  it("keeps at most 2000 removed entries per account", async () => {
    const user = await freshUser();
    const now = Date.now();
    await conn()
      .insertInto("user_memorize_verses")
      .values(
        Array.from({ length: 2001 }, (_, i) => ({
          user_id: user.userId,
          id: `gone-${i}`,
          version_key: version,
          book_id: 43,
          chapter_number: 3,
          verse_start: 1,
          verse_end: 1,
          created_at: new Date(now - 10_000).toISOString(),
          updated_at: new Date(now - 10_000).toISOString(),
          deleted_at: new Date(now - 10_000).toISOString(),
          saved_at: new Date(now - (2001 - i) * 1000),
        })),
      )
      .execute();
    await sync(user, [verse()]);
    const removed = await conn()
      .selectFrom("user_memorize_verses")
      .select("id")
      .where("user_id", "=", user.userId)
      .where("deleted_at", "is not", null)
      .execute();
    expect(removed).toHaveLength(2000);
    expect(removed.some((r) => r.id === "gone-0")).toBe(false);
  });

  it("forgets removals the server learned of 180 days ago", async () => {
    const user = await freshUser();
    const old = verse({ deleted_at: new Date().toISOString() });
    await conn()
      .insertInto("user_memorize_verses")
      .values({
        user_id: user.userId,
        id: old.id,
        version_key: old.version_key,
        book_id: old.book_id,
        chapter_number: old.chapter_number,
        verse_start: old.verse_start,
        verse_end: old.verse_end,
        created_at: old.created_at,
        updated_at: old.updated_at,
        deleted_at: old.deleted_at,
        saved_at: new Date(Date.now() - 181 * 86_400_000),
      })
      .execute();
    expect(await list(user)).toEqual([]);
    await sync(user, [verse()]);
    const left = await conn()
      .selectFrom("user_memorize_verses")
      .select("id")
      .where("user_id", "=", user.userId)
      .where("id", "=", old.id)
      .execute();
    expect(left).toEqual([]);
  });
});
