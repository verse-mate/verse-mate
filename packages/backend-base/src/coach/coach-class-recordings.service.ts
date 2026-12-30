import { sql } from "kysely";
import type { db } from "../shared/shared.plugin";
import { ObjectStorageService } from "../shared/storage/storage.service";

/**
 * Class recordings for students who missed a class (ThorSPB/notetaker D33).
 *
 * The notetaker records every class it joins and, after the class, uploads
 * the video here: it registers the recording (one row, `uploading`), PUTs the
 * file straight to object storage through a presigned address, then marks it
 * ready. Each class's page (`/class/<share token>`, no sign-in) lists its ready
 * recordings, newest first; playing one mints a short-lived address for that
 * one file, so object storage serves the bytes (Range requests included) and
 * the API never sits in the data path. A recording expires 90 days after the
 * class, like the notetaker's own copy, and the notetaker deletes both.
 */

/** How long a recording stays listed: the notetaker's video retention. */
export const CLASS_RECORDING_DAYS = 90;
/** An upload address lives long enough for a slow home uplink. */
export const UPLOAD_URL_SECONDS = 6 * 3600;
/** A playback address outlives a two-hour class with pauses. */
export const WATCH_URL_SECONDS = 4 * 3600;
/** Larger than any class the bot records (a 75-minute class is ~150 MB). */
export const MAX_RECORDING_BYTES = 10 * 1024 ** 3;

export type RecordingStorage = Pick<
  ObjectStorageService,
  "getGlobalObjectUploadUrl" | "getGlobalObjectUrl" | "deleteObject"
>;

export interface PublicClassPage {
  className: string;
  timeZone: string | null;
  recordings: Array<{
    id: string;
    startedAt: string;
    durationS: number | null;
  }>;
}

const SHARE_TOKEN = /^[a-f0-9]{32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ClassRecordingsService {
  private readonly storage: RecordingStorage;

  constructor(
    private readonly db: db,
    storage?: RecordingStorage,
  ) {
    this.storage = storage ?? new ObjectStorageService();
  }

  private conn() {
    return this.db.getOrCreateConnection();
  }

  private static keyFor(classId: string, recordingId: string): string {
    return `coach/class-recordings/${classId}/${recordingId}.mp4`;
  }

  /** The notetaker registers a finished class's video. null → no such class
   *  (or bad input, which the caller reports as a 400 by checking first). */
  async register(input: {
    classId: string;
    startedAt: string;
    durationS: number | null;
    sizeBytes: number;
  }): Promise<{
    recordingId: string;
    uploadUrl: string;
    expiresAt: string;
  } | null> {
    if (!UUID.test(input.classId)) return null;
    const started = new Date(input.startedAt);
    if (Number.isNaN(started.getTime())) return null;
    const exists = await this.conn()
      .selectFrom("coach_classes")
      .select("id")
      .where("id", "=", input.classId)
      .executeTakeFirst();
    if (!exists) return null;
    const expires = new Date(
      started.getTime() + CLASS_RECORDING_DAYS * 86_400_000,
    );
    const id = crypto.randomUUID();
    const key = ClassRecordingsService.keyFor(input.classId, id);
    await this.conn()
      .insertInto("coach_class_recordings")
      .values({
        id,
        class_id: input.classId,
        started_at: started,
        duration_s: input.durationS,
        size_bytes: input.sizeBytes,
        storage_key: key,
        expires_at: expires,
      })
      .execute();
    const uploadUrl = await this.storage.getGlobalObjectUploadUrl({
      key,
      expiresInSeconds: UPLOAD_URL_SECONDS,
      contentLength: input.sizeBytes,
      contentType: "video/mp4",
    });
    return { recordingId: id, uploadUrl, expiresAt: expires.toISOString() };
  }

  /** The upload finished: the recording appears on its class's page. */
  async complete(recordingId: string): Promise<boolean> {
    if (!UUID.test(recordingId)) return false;
    const res = await this.conn()
      .updateTable("coach_class_recordings")
      .set({ status: "ready" })
      .where("id", "=", recordingId)
      .executeTakeFirst();
    return Number(res.numUpdatedRows ?? 0) > 0;
  }

  /** Delete a recording: its file, then its row (the notetaker's retention).
   *  false → no such recording. A file that can't be deleted keeps its row,
   *  so the next attempt finds it again. */
  async remove(recordingId: string): Promise<boolean> {
    if (!UUID.test(recordingId)) return false;
    const row = await this.conn()
      .selectFrom("coach_class_recordings")
      .select("storage_key")
      .where("id", "=", recordingId)
      .executeTakeFirst();
    if (!row) return false;
    if (!(await this.storage.deleteObject(row.storage_key)))
      throw new Error("the recording's file could not be deleted");
    await this.conn()
      .deleteFrom("coach_class_recordings")
      .where("id", "=", recordingId)
      .execute();
    return true;
  }

  /** Before a class is deleted: its recordings' files (the rows go with the
   *  class). Best effort: a file left behind is only storage, never shown. */
  async removeAllFor(classId: string): Promise<void> {
    const rows = await this.conn()
      .selectFrom("coach_class_recordings")
      .select("storage_key")
      .where("class_id", "=", classId)
      .execute();
    for (const r of rows) await this.storage.deleteObject(r.storage_key);
  }

  /** A class's page: its name and ready, unexpired recordings, newest first.
   *  null → no class has this token (never shared, turned off, or replaced). */
  async publicPage(token: string): Promise<PublicClassPage | null> {
    if (!SHARE_TOKEN.test(token)) return null;
    const cls = await this.conn()
      .selectFrom("coach_classes")
      .select(["id", "name", "time_zone"])
      .where("share_token", "=", token)
      .executeTakeFirst();
    if (!cls) return null;
    const rows = await this.conn()
      .selectFrom("coach_class_recordings")
      .select(["id", "started_at", "duration_s"])
      .where("class_id", "=", cls.id)
      .where("status", "=", "ready")
      .where("expires_at", ">", sql<Date>`now()`)
      .orderBy("started_at", "desc")
      .execute();
    return {
      className: cls.name,
      timeZone: cls.time_zone,
      recordings: rows.map((r) => ({
        id: r.id,
        startedAt: new Date(r.started_at).toISOString(),
        durationS: r.duration_s,
      })),
    };
  }

  /** A short-lived address to play one recording of the class this token
   *  opens. null → not that class's, not ready, expired, or no such token. */
  async watchUrl(
    token: string,
    recordingId: string,
  ): Promise<{ url: string; expiresAt: string } | null> {
    if (!SHARE_TOKEN.test(token) || !UUID.test(recordingId)) return null;
    const row = await this.conn()
      .selectFrom("coach_class_recordings as r")
      .innerJoin("coach_classes as c", "c.id", "r.class_id")
      .select("r.storage_key")
      .where("c.share_token", "=", token)
      .where("r.id", "=", recordingId)
      .where("r.status", "=", "ready")
      .where("r.expires_at", ">", sql<Date>`now()`)
      .executeTakeFirst();
    if (!row) return null;
    const url = await this.storage.getGlobalObjectUrl({
      key: row.storage_key,
      expiresInSeconds: WATCH_URL_SECONDS,
    });
    return {
      url,
      expiresAt: new Date(Date.now() + WATCH_URL_SECONDS * 1000).toISOString(),
    };
  }
}

/** A new share token: 32 hex characters (128 random bits), like the
 *  migration's default. */
export function newShareToken(): string {
  return crypto.randomUUID().replaceAll("-", "");
}
