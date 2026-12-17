import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { sql } from "kysely";

import type { db } from "../shared/shared.plugin";
import { MULTIPART_PART_SIZE_BYTES } from "../shared/storage/bun-s3.helper";
import { ObjectStorageService } from "../shared/storage/storage.service";
import { lockMeetings } from "./coach-class-meeting";
import { headCopy } from "./coach-session-state";
import { botClassKey, markLikelyDuplicate } from "./coach-upload.service";
import type { FirefliesDetailClient } from "./fireflies.client";
import type { CoachReportsWriter } from "./repository/coach-reports.repository";

/**
 * Retrieving and retaining a session's source material (change:
 * port-coach-pipeline, task 4.4).
 *
 * The provider's share links expire. A report is a judgement about a session,
 * and a judgement whose evidence has evaporated cannot be reviewed, disputed or
 * re-scored, so the recording and the transcript are copied into VerseMate's
 * own storage and addressed by OUR key. After that the provider link expiring
 * changes nothing.
 */

export type RetainFailure =
  | "unknown-session"
  | "no-transcript"
  | "no-video"
  | "untrusted-video-host"
  | "non-public-video-host"
  | "recording-too-large"
  | "recording-truncated"
  | "retrieval-failed";

const RETRIEVAL_STALL_MS = 2 * 60 * 1000;
const RETRIEVAL_TIMEOUT_MS = 2 * 60 * 60 * 1000;

class RetrievalGivenUp extends Error {}

function withoutUrl(error: unknown, doing: string): Error {
  const code =
    (error as { code?: string })?.code ??
    (error as { name?: string })?.name ??
    "Error";
  return new Error(`${code} ${doing}`);
}

class ResumeRefused extends RetrievalGivenUp {
  constructor(
    why: string,
    readonly failure: RetainFailure = "recording-truncated",
  ) {
    super(why);
  }
}

const TRANSIENT_STATUS = new Set([408, 429, 500, 502, 503, 504]);

function resumeValidator(headers: Headers): string | null {
  const etag = headers.get("etag")?.trim();
  return etag && !etag.startsWith("W/") ? etag : null;
}

export const RETRIEVAL_CHUNK_BYTES = MULTIPART_PART_SIZE_BYTES;

export const RETRIEVAL_CONCURRENCY = 6;

export const MAX_CHUNK_ATTEMPTS = 5;

const RETRY_DELAY_MS = 5000;

const MAX_PART_UPLOADS = 3;

interface ByteRange {
  start: number;
  end: number;
  total: number;
}

function contentRange(headers: Headers): ByteRange | null {
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
    headers.get("content-range")?.trim() ?? "",
  );
  return range
    ? {
        start: Number(range[1]),
        end: Number(range[2]),
        total: Number(range[3]),
      }
    : null;
}

function stallGuard(parent: AbortSignal, ms: number, onStall: () => void) {
  const own = new AbortController();
  const timer = setTimeout(() => {
    own.abort(new Error(`no progress for ${ms / 1000}s`));
    onStall();
  }, ms);
  return {
    signal: AbortSignal.any([parent, own.signal]),
    touch: () => timer.refresh(),
    done: () => clearTimeout(timer),
  };
}

interface RetrievalMeter {
  received: number;
  total: number | null;
  retried: number;
  peakRss: number;
  mode: string;
}

const mb = (bytes: number) => `${(bytes / 1024 ** 2).toFixed(1)} MB`;

const RETRIEVAL_PROGRESS_MS = 5 * 60 * 1000;

export const MAX_VIDEO_REDIRECTS = 3;

export const MAX_RECORDING_BYTES = 8 * 1024 ** 3;

const NON_PUBLIC = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  NON_PUBLIC.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 96],
  ["64:ff9b::", 96],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  NON_PUBLIC.addSubnet(net, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  return !NON_PUBLIC.check(address, family === 4 ? "ipv4" : "ipv6");
}

async function systemResolve(hostname: string): Promise<string[]> {
  return (await lookup(hostname, { all: true })).map((a) => a.address);
}

function declaredLength(headers: Headers): number | null {
  const raw = headers.get("content-length")?.trim() ?? "";
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

class RecordingTooLarge extends Error {}

export class Mp4BoxWalk {
  private seen = 0;
  private boxEnd = 0;
  private header: number[] = [];
  private broken = false;
  private readonly types = new Set<string>();

  feed(chunk: Uint8Array): void {
    let i = 0;
    while (i < chunk.length && !this.broken) {
      if (this.seen < this.boxEnd) {
        const skip = Math.min(chunk.length - i, this.boxEnd - this.seen);
        i += skip;
        this.seen += skip;
        continue;
      }
      this.header.push(chunk[i]);
      i += 1;
      this.seen += 1;
      this.readHeader();
    }
  }

  private readHeader(): void {
    if (this.header.length < 8) return;
    const head = Uint8Array.from(this.header);
    const view = new DataView(head.buffer);
    const short = view.getUint32(0);
    if (short === 1 && this.header.length < 16) return;
    const size =
      short === 1 ? view.getUint32(8) * 2 ** 32 + view.getUint32(12) : short;
    if (size < this.header.length) {
      this.broken = true;
      return;
    }
    this.types.add(String.fromCharCode(...head.subarray(4, 8)));
    this.boxEnd = this.seen - this.header.length + size;
    this.header = [];
  }

  complete(): boolean {
    return !this.broken && this.seen === this.boxEnd && this.types.has("moov");
  }
}

/**
 * Hosts the recording may be fetched from.
 *
 * `video_url` is PROVIDER-SUPPLIED and was fetched verbatim, so a compromised
 * or mis-scoped provider response could point the backend at anything the
 * container can reach, link-local metadata, an internal service, and the
 * response was streamed straight into our bucket. That is server-side request
 * forgery with a write primitive. An allowlist is the cheap correct answer, and
 * anything off it is a retrieval failure, which the retry and re-share path
 * already handles.
 *
 * Override with COACH_VIDEO_HOST_ALLOWLIST so a provider CDN move is a config
 * change rather than a deploy.
 */
function allowedVideoHosts(): string[] {
  const configured = (process.env.COACH_VIDEO_HOST_ALLOWLIST ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return configured.length > 0 ? configured : ["fireflies.ai"];
}

/** True when the URL is https and its host is on the allowlist. */
export function isAllowedVideoUrl(
  raw: string,
  hosts: string[] = allowedVideoHosts(),
): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "") return false;
  const host = url.hostname.toLowerCase();
  return hosts.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`),
  );
}

type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

export function pinnedFetch(
  url: string,
  init: RequestInit,
  address: string,
  delegate: Fetch = fetch,
): Promise<Response> {
  const target = new URL(url);
  const name = target.hostname;
  target.hostname = isIP(address) === 6 ? `[${address}]` : address;
  return delegate(target.toString(), {
    ...init,
    headers: { ...(init.headers as Record<string, string>), host: name },
    tls: { serverName: name },
  } as RequestInit);
}

export interface RetainResult {
  retained: boolean;
  reason?: RetainFailure;
  recordingBytes?: number;
}

/** Injected so retention is testable without a bucket or a provider. */
export interface ArchiveDeps {
  storage?: Pick<
    ObjectStorageService,
    | "putGlobalObjectStream"
    | "putGlobalObject"
    | "deleteObject"
    | "startGlobalMultipart"
  >;
  fetch?: (
    url: string,
    init: RequestInit,
    address: string,
  ) => Promise<Response>;
  resolve?: (hostname: string) => Promise<string[]>;
  maxRecordingBytes?: number;
  /**
   * The hosts THIS archive fetches recordings from, in place of
   * COACH_VIDEO_HOST_ALLOWLIST. The notetaker shadow's archive names only the
   * notetaker's gateway, so allowing it never widens what the Fireflies
   * archive accepts. The https and public-address checks apply either way.
   */
  videoHosts?: string[];
  stallTimeoutMs?: number;
  retrievalTimeoutMs?: number;
  retryDelayMs?: number;
  chunkBytes?: number;
  concurrency?: number;
}

export class CoachArchiveService {
  private readonly storage: NonNullable<ArchiveDeps["storage"]>;
  private readonly fetchImpl: NonNullable<ArchiveDeps["fetch"]>;
  private readonly resolve: NonNullable<ArchiveDeps["resolve"]>;
  private readonly maxRecordingBytes: number;
  private readonly videoHosts: string[] | undefined;
  private readonly stallTimeoutMs: number;
  private readonly retrievalTimeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly chunkBytes: number;
  private readonly concurrency: number;

  constructor(
    private readonly db: db,
    private readonly fireflies: FirefliesDetailClient,
    deps: ArchiveDeps = {},
  ) {
    this.storage = deps.storage ?? new ObjectStorageService();
    this.fetchImpl = deps.fetch ?? pinnedFetch;
    this.resolve = deps.resolve ?? systemResolve;
    this.maxRecordingBytes = deps.maxRecordingBytes ?? MAX_RECORDING_BYTES;
    this.videoHosts = deps.videoHosts?.map((h) => h.trim().toLowerCase());
    this.stallTimeoutMs = deps.stallTimeoutMs ?? RETRIEVAL_STALL_MS;
    this.retrievalTimeoutMs = deps.retrievalTimeoutMs ?? RETRIEVAL_TIMEOUT_MS;
    this.retryDelayMs = deps.retryDelayMs ?? RETRY_DELAY_MS;
    this.chunkBytes = deps.chunkBytes ?? RETRIEVAL_CHUNK_BYTES;
    this.concurrency = deps.concurrency ?? RETRIEVAL_CONCURRENCY;
  }

  private allowed(url: string): boolean {
    return isAllowedVideoUrl(url, this.videoHosts ?? allowedVideoHosts());
  }

  /** Where a session's material lives. Our key, never the provider's URL. */
  static recordingKey(sourceSessionId: string): string {
    return `coach/sessions/${sourceSessionId}/recording.mp4`;
  }

  static transcriptKey(sourceSessionId: string): string {
    return `coach/sessions/${sourceSessionId}/transcript.json`;
  }

  async retain(sourceSessionId: string): Promise<RetainResult> {
    const conn = this.db.getOrCreateConnection();
    const session = await conn
      .selectFrom("coach_intake_sessions")
      .select([
        "source_session_id",
        "coach_id",
        "rotating_class_id",
        "class_key",
        "source",
      ])
      .where("source_session_id", "=", sourceSessionId)
      .executeTakeFirst();
    if (!session) return { retained: false, reason: "unknown-session" };

    const leaderName = session.coach_id
      ? (
          await conn
            .selectFrom("coach_leaders")
            .select("name")
            .where("slug", "=", session.coach_id)
            .executeTakeFirst()
        )?.name ?? null
      : null;

    const detail = await this.fireflies.getTranscript(
      sourceSessionId,
      leaderName,
    );
    if (!detail) return { retained: false, reason: "no-transcript" };

    // No audio-only reports, and no report at all without retained source
    // material: a session scored without video has nothing to judge Visual
    // Aids against, and the report would silently mean something different
    // from every other report.
    if (!detail.video_url) return { retained: false, reason: "no-video" };

    // The provider hands us this URL; it is not ours to trust.
    if (!this.allowed(detail.video_url)) {
      console.error(
        `[COACH-ARCHIVE] refusing ${sourceSessionId}: video host not allowed`,
      );
      return { retained: false, reason: "untrusted-video-host" };
    }

    const recordingBytes = await this.retrieveRecording(
      sourceSessionId,
      detail.video_url,
    );
    if (typeof recordingBytes !== "number") {
      return { retained: false, reason: recordingBytes };
    }
    const recordingKey = CoachArchiveService.recordingKey(sourceSessionId);

    // The transcript is stored as OUR pseudonymised form, not the provider's
    // payload: the provider's carries speaker names, and open question 4 says
    // none are stored (task 4.3a).
    const transcriptKey = CoachArchiveService.transcriptKey(sourceSessionId);
    const transcriptBody = JSON.stringify({
      sourceSessionId,
      title: detail.title,
      dateString: detail.dateString,
      duration: detail.duration,
      sentences: detail.sentences,
    });
    await this.storage.putGlobalObject({
      key: transcriptKey,
      body: Buffer.from(transcriptBody, "utf8"),
      contentType: "application/json",
    });

    await this.recordAsset({
      coachId: session.coach_id,
      sourceSessionId,
      kind: "recording",
      storageKey: recordingKey,
      byteSize: recordingBytes,
      contentType: "video/mp4",
    });
    await this.recordAsset({
      coachId: session.coach_id,
      sourceSessionId,
      kind: "transcript",
      storageKey: transcriptKey,
      byteSize: Buffer.byteLength(transcriptBody, "utf8"),
      contentType: "application/json",
    });

    const writer = conn as CoachReportsWriter;
    const classKey =
      session.source === "notetaker"
        ? session.class_key ??
          (detail.classId && session.rotating_class_id === null
            ? `class:${detail.classId}`
            : await botClassKey(writer, {
                coachId: session.coach_id,
                rotatingClassId: session.rotating_class_id,
                meetingLink: detail.meeting_link ?? null,
              }))
        : await botClassKey(writer, {
            coachId: session.coach_id,
            rotatingClassId: session.rotating_class_id,
            meetingLink: detail.meeting_link ?? null,
          });
    const moved = await conn.transaction().execute(async (trx) => {
      await lockMeetings(trx);
      return trx
        .updateTable("coach_intake_sessions")
        .set({
          state: "retained",
          retry_count: 0,
          meeting_link: detail.meeting_link ?? null,
          class_key: classKey,
          updated_at: sql`NOW()`,
        })
        .where("source_session_id", "=", sourceSessionId)
        .where("state", "in", ["observed", "held"])
        .where(headCopy)
        .executeTakeFirst();
    });
    if (Number(moved.numUpdatedRows) > 0)
      await markLikelyDuplicate(writer, sourceSessionId);

    return { retained: true, recordingBytes };
  }

  private async retrieveRecording(
    sourceSessionId: string,
    videoUrl: string,
  ): Promise<number | RetainFailure> {
    const started = Date.now();
    const abort = new AbortController();
    const ceiling = setTimeout(
      () =>
        abort.abort(
          new RetrievalGivenUp(
            `not finished after ${this.retrievalTimeoutMs / 1000}s`,
          ),
        ),
      this.retrievalTimeoutMs,
    );
    const meter: RetrievalMeter = {
      received: 0,
      total: null,
      retried: 0,
      peakRss: 0,
      mode: "",
    };
    const progress = () => {
      const rss = process.memoryUsage().rss;
      meter.peakRss = Math.max(meter.peakRss, rss);
      const elapsed = Math.max((Date.now() - started) / 1000, 0.001);
      return `${mb(meter.received)}${meter.total === null ? "" : ` of ${mb(meter.total)}`} in ${Math.round(elapsed)}s, ${(meter.received / 1024 ** 2 / elapsed).toFixed(2)} MB/s${meter.mode}, ${meter.retried} retried, rss ${mb(rss)} (peak ${mb(meter.peakRss)})`;
    };
    const report = setInterval(
      () => console.log(`[COACH-ARCHIVE] ${sourceSessionId}: ${progress()}`),
      RETRIEVAL_PROGRESS_MS,
    );
    const answered = async (headers?: Record<string, string>) => {
      const guard = stallGuard(abort.signal, this.stallTimeoutMs, () =>
        abort.abort(
          new RetrievalGivenUp(`no answer for ${this.stallTimeoutMs / 1000}s`),
        ),
      );
      try {
        return await this.fetchFollowingAllowedRedirects(
          videoUrl,
          guard.signal,
          headers,
        );
      } finally {
        guard.done();
      }
    };
    try {
      const probe = await answered({ range: "bytes=0-0" });
      if (!(probe instanceof Response)) return probe;

      let stored: number | RetainFailure;
      const range = contentRange(probe.headers);
      if (probe.status === 206 && range?.start === 0) {
        await probe.body?.cancel().catch(() => undefined);
        meter.total = range.total;
        if (range.total > this.maxRecordingBytes) return "recording-too-large";
        if (range.total === 0) return "recording-truncated";
        stored = await this.retrieveInChunks(
          sourceSessionId,
          videoUrl,
          range.total,
          resumeValidator(probe.headers),
          abort,
          meter,
        );
      } else {
        let whole = probe;
        if (probe.status === 206 || probe.status === 416) {
          await probe.body?.cancel().catch(() => undefined);
          const again = await answered();
          if (!(again instanceof Response)) return again;
          whole = again;
        }
        if (!whole.ok || whole.status === 206 || !whole.body)
          return "retrieval-failed";
        stored = await this.retrieveAsOneStream(
          sourceSessionId,
          whole,
          abort,
          meter,
        );
      }
      if (typeof stored === "number")
        console.log(`[COACH-ARCHIVE] ${sourceSessionId}: stored ${progress()}`);
      return stored;
    } catch (error) {
      const reason = abort.signal.reason;
      if (!(reason instanceof RetrievalGivenUp)) throw error;
      console.error(
        `[COACH-ARCHIVE] ${sourceSessionId}: recording retrieval given up, ${reason.message} (${progress()})`,
      );
      return reason instanceof ResumeRefused
        ? reason.failure
        : "retrieval-failed";
    } finally {
      clearTimeout(ceiling);
      clearInterval(report);
    }
  }

  private async retrieveInChunks(
    sourceSessionId: string,
    videoUrl: string,
    total: number,
    validator: string | null,
    abort: AbortController,
    meter: RetrievalMeter,
  ): Promise<number | RetainFailure> {
    const size = this.chunkBytes;
    const count = Math.ceil(total / size);
    const lanes = Math.min(this.concurrency, count);
    meter.mode = ` in ${count} chunks, ${lanes} at a time`;
    const giveUp = (error: RetrievalGivenUp) => {
      abort.abort(error);
      return error;
    };

    const fetchChunk = async (
      index: number,
      buffer: Uint8Array,
    ): Promise<Uint8Array> => {
      const start = index * size;
      const end = Math.min(start + size, total) - 1;
      const label = `chunk ${index + 1} of ${count}`;
      const bytes = buffer.subarray(0, end - start + 1);
      let got = 0;
      let lost = 0;
      for (;;) {
        if (abort.signal.aborted) throw abort.signal.reason;
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        const guard = stallGuard(abort.signal, this.stallTimeoutMs, () => {
          reader?.cancel().catch(() => undefined);
        });
        const from = start + got;
        const before = got;
        try {
          const response = await this.fetchFollowingAllowedRedirects(
            videoUrl,
            guard.signal,
            {
              range: `bytes=${from}-${end}`,
              ...(validator === null ? {} : { "if-range": validator }),
            },
          );
          if (!(response instanceof Response)) {
            if (response === "retrieval-failed")
              throw new Error("the request did not reach the provider");
            throw giveUp(new ResumeRefused(`${label}: ${response}`, response));
          }
          if (TRANSIENT_STATUS.has(response.status)) {
            await response.body?.cancel().catch(() => undefined);
            throw new Error(`status ${response.status}`);
          }
          const range = contentRange(response.headers);
          if (
            response.status !== 206 ||
            !response.body ||
            range?.start !== from ||
            range.end !== end ||
            range.total !== total
          ) {
            await response.body?.cancel().catch(() => undefined);
            throw giveUp(
              new ResumeRefused(
                `${label}: the provider answered ${response.status} ${response.headers.get("content-range") ?? ""} for bytes ${from}-${end}`,
              ),
            );
          }
          reader = (response.body as ReadableStream<Uint8Array>).getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            guard.touch();
            if (got + value.byteLength > bytes.byteLength)
              throw new Error("the provider sent more than was asked");
            bytes.set(value, got);
            got += value.byteLength;
            meter.received += value.byteLength;
          }
          if (got !== bytes.byteLength)
            throw new Error(`ended after ${got} of ${bytes.byteLength} bytes`);
          return bytes;
        } catch (error) {
          await reader?.cancel().catch(() => undefined);
          if (abort.signal.aborted) throw abort.signal.reason;
          lost = got > before ? 1 : lost + 1;
          const why = error instanceof Error ? error.message : String(error);
          if (lost >= MAX_CHUNK_ATTEMPTS)
            throw giveUp(
              new RetrievalGivenUp(
                `${label} failed ${lost} times in a row at byte ${start + got}, last: ${why}`,
              ),
            );
          meter.retried += 1;
          console.log(
            `[COACH-ARCHIVE] ${sourceSessionId}: ${label} retried from byte ${start + got} (${why})`,
          );
          await Bun.sleep(this.retryDelayMs * lost);
        } finally {
          guard.done();
        }
      }
    };

    const key = CoachArchiveService.recordingKey(sourceSessionId);
    const upload = await this.storage.startGlobalMultipart({
      key,
      contentType: "video/mp4",
    });
    let next = 0;
    const lane = async () => {
      const buffer = new Uint8Array(size);
      while (!abort.signal.aborted && next < count) {
        const index = next;
        next += 1;
        const bytes = await fetchChunk(index, buffer);
        for (let tries = 1; ; tries += 1) {
          if (abort.signal.aborted) return;
          try {
            await upload.uploadPart(index + 1, bytes);
            break;
          } catch (error) {
            if (tries >= MAX_PART_UPLOADS) throw error;
            await Bun.sleep(this.retryDelayMs * tries);
          }
        }
        meter.peakRss = Math.max(meter.peakRss, process.memoryUsage().rss);
      }
    };
    const settled = await Promise.allSettled(
      Array.from({ length: lanes }, () =>
        lane().catch((error) => {
          if (!abort.signal.aborted) abort.abort(error);
          throw error;
        }),
      ),
    );
    const failed = settled.find((r) => r.status === "rejected");
    if (failed || abort.signal.aborted) {
      await upload.abort();
      throw abort.signal.reason ?? (failed as PromiseRejectedResult).reason;
    }
    try {
      return await upload.complete();
    } catch (error) {
      await upload.abort();
      throw error;
    }
  }

  private async retrieveAsOneStream(
    sourceSessionId: string,
    response: Response,
    abort: AbortController,
    meter: RetrievalMeter,
  ): Promise<number | RetainFailure> {
    meter.mode = " as one stream";
    const limit = this.maxRecordingBytes;
    const declared = declaredLength(response.headers);
    meter.total = declared;
    if (declared !== null && declared > limit) {
      await response.body?.cancel();
      return "recording-too-large";
    }
    const source = (response.body as ReadableStream<Uint8Array>).getReader();
    let failBody: ((error: Error) => void) | undefined;
    const guard = stallGuard(abort.signal, this.stallTimeoutMs, () => {
      const error = new RetrievalGivenUp(
        `no progress for ${this.stallTimeoutMs / 1000}s`,
      );
      abort.abort(error);
      failBody?.(error);
    });
    const onCeiling = () => failBody?.(abort.signal.reason);
    abort.signal.addEventListener("abort", onCeiling);
    const boxes = new Mp4BoxWalk();
    let streamed = 0;
    const bounded = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          failBody = (error) => {
            controller.error(error);
            source.cancel(error).catch(() => undefined);
          };
        },
        async pull(controller) {
          const { done, value } = await source.read();
          if (done) return controller.close();
          guard.touch();
          streamed += value.byteLength;
          meter.received = streamed;
          if (streamed > limit) {
            controller.error(new RecordingTooLarge());
            await source.cancel().catch(() => undefined);
            return;
          }
          if (declared === null) boxes.feed(value);
          controller.enqueue(value);
        },
        cancel(reason) {
          return source.cancel(reason);
        },
      },
      { highWaterMark: 0 },
    );

    const recordingKey = CoachArchiveService.recordingKey(sourceSessionId);
    try {
      let recordingBytes: number;
      try {
        recordingBytes = await this.storage.putGlobalObjectStream({
          key: recordingKey,
          body: bounded,
          contentType: "video/mp4",
        });
      } catch (error) {
        await source.cancel().catch(() => undefined);
        await this.storage.deleteObject(recordingKey).catch(() => false);
        if (streamed > limit) return "recording-too-large";
        throw error;
      }
      if (
        recordingBytes === 0 ||
        (declared === null ? !boxes.complete() : recordingBytes !== declared)
      ) {
        await this.storage.deleteObject(recordingKey).catch(() => false);
        return "recording-truncated";
      }
      return recordingBytes;
    } finally {
      guard.done();
      abort.signal.removeEventListener("abort", onCeiling);
    }
  }

  private async fetchFollowingAllowedRedirects(
    first: string,
    signal: AbortSignal,
    headers?: Record<string, string>,
  ): Promise<Response | RetainFailure> {
    let url = first;
    for (let hop = 0; hop <= MAX_VIDEO_REDIRECTS; hop += 1) {
      const address = await this.publicAddress(url);
      if (!isIP(address)) return address as RetainFailure;
      const { protocol, host } = new URL(url);
      const origin = `${protocol}//${host}`;
      let response: Response;
      try {
        response = await this.fetchImpl(
          url,
          { signal, redirect: "manual", headers },
          address,
        );
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        throw withoutUrl(error, `fetching ${origin}`);
      }
      const location = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || !location) {
        return response;
      }
      await response.body?.cancel();
      try {
        url = new URL(location, url).toString();
      } catch (error) {
        throw withoutUrl(error, `following a redirect from ${origin}`);
      }
      if (!this.allowed(url)) {
        const target = new URL(url);
        console.error(
          `[COACH-ARCHIVE] refusing a redirect off the allowlist, to ${target.protocol}//${target.host}`,
        );
        return "untrusted-video-host";
      }
    }
    return "retrieval-failed";
  }

  private async publicAddress(url: string): Promise<string | RetainFailure> {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    let addresses: string[];
    try {
      addresses = isIP(host) ? [host] : await this.resolve(host);
    } catch {
      return "retrieval-failed";
    }
    if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
      console.error(
        "[COACH-ARCHIVE] refusing a video host that resolves to a non-public address",
      );
      return "non-public-video-host";
    }
    return addresses[0];
  }

  /**
   * Upsert on (source_session_id, kind), so a re-poll of an already-retained
   * session refreshes the row rather than staging a second copy of the video.
   */
  private async recordAsset(input: {
    coachId: string | null;
    sourceSessionId: string;
    kind: "recording" | "transcript";
    storageKey: string;
    byteSize: number;
    contentType: string;
  }): Promise<void> {
    await sql`
      INSERT INTO coach_session_assets
        (coach_id, source_session_id, kind, storage_key, byte_size, content_type)
      VALUES (
        ${input.coachId ?? ""}, ${input.sourceSessionId}, ${input.kind},
        ${input.storageKey}, ${input.byteSize}, ${input.contentType}
      )
      ON CONFLICT (source_session_id, kind) DO UPDATE SET
        storage_key  = EXCLUDED.storage_key,
        byte_size    = EXCLUDED.byte_size,
        content_type = EXCLUDED.content_type
    `.execute(this.db.getOrCreateConnection());
  }
}
