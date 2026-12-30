import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The link between Class Setup and the VerseMate notetaker (the bot that joins
 * and records each class; ThorSPB/notetaker, its gateway at NOTETAKER_URL).
 *
 *   - The notetaker reads every class to record from GET /coach/notetaker/classes,
 *     with NOTETAKER_VERSEMATE_TOKEN as its bearer.
 *   - After any class changes, the backend tells it so (POST
 *     /versemate/classes-changed) and it reads the list again. No polling.
 *   - The admin screen asks it which coaches connected their Zoom account and
 *     what those coaches have scheduled (GET /versemate/zoom).
 *   - A coach's Class Setup creates, reschedules and deletes a class's Zoom
 *     meeting in the coach's own connected account (POST /versemate/meetings,
 *     /update, /delete; notetaker D31), only when the coach asks.
 *
 * Both variables unset (local dev, tests): the feed refuses every caller and
 * nothing is sent.
 */
export const NOTETAKER_URL = "NOTETAKER_URL";
export const NOTETAKER_TOKEN = "NOTETAKER_VERSEMATE_TOKEN";

/** Where a coach connects their Zoom account; returns them to versemate.org. */
export const NOTETAKER_CONNECT_URL =
  "https://notetaker.thorsp.net/zoom/install?from=versemate";

/** The same, started in the coach portal: Zoom returns the coach to
 *  app.versemate.org/coach/sessions?zoom=connected. */
export const NOTETAKER_PORTAL_CONNECT_URL =
  "https://notetaker.thorsp.net/zoom/install?from=portal";

/** Comma-separated account addresses whose portal Connect link opens the Zoom
 *  app's development version (notetaker D30, D32): its owner's EU account,
 *  and the login Zoom's reviewers test an update with. */
export const NOTETAKER_DEV_CONNECT_EMAILS = "NOTETAKER_DEV_CONNECT_EMAILS";

const LINK_TTL_S = 7 * 24 * 3600;

/** The portal's Connect link for a signed-in account (notetaker D32): it
 *  carries the account, signed with the token both sides share, so the
 *  notetaker ties the Zoom account that authorizes to it, whatever its
 *  address. `email`: the account's verified address, for the development
 *  version's allow list. Unsigned when the notetaker is not configured. */
export function portalConnectUrl(
  userId: string,
  email: string | null,
  now: number = Date.now(),
): string {
  const token = (process.env[NOTETAKER_TOKEN] ?? "").trim();
  const dev = (process.env[NOTETAKER_DEV_CONNECT_EMAILS] ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes((email ?? "").toLowerCase());
  let url = NOTETAKER_PORTAL_CONNECT_URL + (dev && email ? "&dev=1" : "");
  if (token && /^[A-Za-z0-9-]{1,64}$/.test(userId)) {
    const exp = Math.floor(now / 1000) + LINK_TTL_S;
    const mac = createHmac("sha256", token)
      .update(`vm:${userId}.${exp}`)
      .digest("hex")
      .slice(0, 32);
    url += `&vm=${userId}.${exp}.${mac}`;
  }
  return url;
}

const TIMEOUT_MS = 8000;

function config(): { url: string; token: string } | null {
  const url = (process.env[NOTETAKER_URL] ?? "").trim().replace(/\/+$/, "");
  const token = (process.env[NOTETAKER_TOKEN] ?? "").trim();
  return url && token ? { url, token } : null;
}

/** True when `authorization` is "Bearer <NOTETAKER_VERSEMATE_TOKEN>". */
export function notetakerTokenOk(authorization: string | undefined): boolean {
  const token = (process.env[NOTETAKER_TOKEN] ?? "").trim();
  if (!token || !authorization) return false;
  // TextEncoder, not Buffer: frontend-next type-checks this file too, and its
  // lib does not take a Buffer as an ArrayBufferView.
  const expected = new TextEncoder().encode(`Bearer ${token}`);
  const actual = new TextEncoder().encode(authorization);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Tell the notetaker the class list changed. Never throws: the class is
 *  saved either way, and the notetaker re-reads the list when it restarts. */
export async function pingNotetaker(fetchImpl: Fetch = fetch): Promise<void> {
  const cfg = config();
  if (!cfg) return;
  try {
    const res = await fetchImpl(`${cfg.url}/versemate/classes-changed`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    if (!res.ok)
      console.error(`[COACH-NOTETAKER] classes-changed answered ${res.status}`);
  } catch (err) {
    console.error("[COACH-NOTETAKER] classes-changed not delivered:", err);
  }
}

/** A coach who connected their Zoom account to the notetaker. */
export interface NotetakerConnection {
  email: string;
  name: string;
  connectedAt: string | null;
  /** The connection granted the meeting scopes: Class Setup may create,
   *  change and delete its meetings. False → the coach connects again. */
  canManage: boolean;
  /** The VerseMate account that connected it from the portal, or "". */
  vmUser: string;
}

/** A scheduled meeting of a connected coach, in Class Setup's terms. */
export interface NotetakerMeeting {
  meetingId: string;
  topic: string;
  joinUrl: string;
  hostEmail: string;
  classDate: string | null;
  startTime: string | null;
  timeZone: string | null;
  recurrence: string;
  invited: boolean;
  /** The VerseMate account its host's connection is tied to, or "";
   *  internal: matched on, never sent to the portal. */
  hostVmUser?: string;
}

export interface NotetakerZoom {
  connections: NotetakerConnection[];
  meetings: NotetakerMeeting[];
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown): string | null =>
  typeof v === "string" && v ? v : null;

/** A meeting as the notetaker answers it (snake_case) in Class Setup's terms. */
function meetingFrom(m: Record<string, unknown>): NotetakerMeeting {
  return {
    meetingId: str(m.meeting_id),
    topic: str(m.topic),
    joinUrl: str(m.join_url),
    hostEmail: str(m.host_email).toLowerCase(),
    classDate: strOrNull(m.class_date),
    startTime: strOrNull(m.start_time),
    timeZone: strOrNull(m.time_zone),
    recurrence: str(m.recurrence) || "none",
    invited: m.invited === true,
    hostVmUser: str(m.host_vm_user),
  };
}

/** The notetaker's connected coaches and their meetings; null when it is not
 *  configured or does not answer. */
export async function notetakerZoom(
  fetchImpl: Fetch = fetch,
): Promise<NotetakerZoom | null> {
  const cfg = config();
  if (!cfg) return null;
  try {
    const res = await fetchImpl(`${cfg.url}/versemate/zoom`, {
      headers: { authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      console.error(`[COACH-NOTETAKER] zoom list answered ${res.status}`);
      return null;
    }
    const body = (await res.json()) as {
      connections?: Record<string, unknown>[];
      meetings?: Record<string, unknown>[];
    };
    return {
      connections: (body.connections ?? []).map((c) => ({
        email: str(c.email).toLowerCase(),
        name: str(c.name),
        connectedAt: strOrNull(c.connected_at),
        canManage: c.can_manage === true,
        vmUser: str(c.vm_user),
      })),
      meetings: (body.meetings ?? []).map(meetingFrom),
    };
  } catch (err) {
    console.error("[COACH-NOTETAKER] zoom list not available:", err);
    return null;
  }
}

/** The meeting id in a Zoom join link (zoom.us/j/<id>, /w/, /s/, any
 *  subdomain), or null for anything else. */
export function zoomMeetingId(link: string): string | null {
  const m = /zoom\.us\/(?:j|w|s)\/(\d+)/i.exec(link);
  return m?.[1] ?? null;
}

/** One run of the bot for a class: its start, how far it got (starting,
 *  joining, waiting_room, in_meeting, recording, recording_denied, processing,
 *  recorded, failed) and, when it failed, why (not_admitted, recording_denied,
 *  meeting_not_started, bot_error). */
export interface NotetakerRun {
  start: string | null;
  status: string;
  reason: string | null;
  updatedAt: string | null;
}

/** Per class id: its next start on the bot's calendar and its latest runs. */
export type NotetakerActivity = Record<
  string,
  { next: string | null; recent: NotetakerRun[] }
>;

/** What the bot did for each class; null when the notetaker is not
 *  configured or does not answer. */
export async function notetakerActivity(
  fetchImpl: Fetch = fetch,
): Promise<NotetakerActivity | null> {
  const cfg = config();
  if (!cfg) return null;
  try {
    const res = await fetchImpl(`${cfg.url}/versemate/activity`, {
      headers: { authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      console.error(`[COACH-NOTETAKER] activity answered ${res.status}`);
      return null;
    }
    const body = (await res.json()) as {
      classes?: Record<
        string,
        { next?: unknown; recent?: Record<string, unknown>[] }
      >;
    };
    const out: NotetakerActivity = {};
    for (const [id, c] of Object.entries(body.classes ?? {}))
      out[id] = {
        next: strOrNull(c.next),
        recent: (c.recent ?? []).map((r) => ({
          start: strOrNull(r.start),
          status: str(r.status) || "starting",
          reason: strOrNull(r.reason),
          updatedAt: strOrNull(r.updated_at),
        })),
      };
    return out;
  } catch (err) {
    console.error("[COACH-NOTETAKER] activity not available:", err);
    return null;
  }
}

/** Disconnect the Zoom accounts on these addresses (a coach's own, checked by
 *  the caller): revoked at Zoom and deleted by the notetaker. Returns the
 *  addresses it disconnected, or null when the notetaker did not answer. */
export async function notetakerDisconnect(
  emails: string[],
  fetchImpl: Fetch = fetch,
  userId = "",
): Promise<string[] | null> {
  const cfg = config();
  if (!cfg) return null;
  try {
    const res = await fetchImpl(`${cfg.url}/versemate/disconnect`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${cfg.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ emails, user_id: userId }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      console.error(`[COACH-NOTETAKER] disconnect answered ${res.status}`);
      return null;
    }
    const body = (await res.json()) as { disconnected?: unknown[] };
    return (body.disconnected ?? []).map((e) => str(e).toLowerCase());
  } catch (err) {
    console.error("[COACH-NOTETAKER] disconnect not delivered:", err);
    return null;
  }
}

/** True when `zone` is an IANA time zone this runtime knows. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A class, as the notetaker makes its Zoom meeting from it. */
export interface ClassMeeting {
  name: string;
  classDate: string | null;
  startTime: string | null;
  timeZone: string | null;
  recurrence: string;
}

/** Why a class's Zoom meeting could not be created, changed or deleted:
 *  no connected Zoom account on the coach's addresses, a connection made
 *  before the meeting scopes (connect again), a meeting in someone else's
 *  account, a class without date/time/zone, Zoom's own refusal, or the
 *  notetaker not answering. */
export type MeetingProblem =
  | "not_connected"
  | "reconnect_required"
  | "not_their_meeting"
  | "invalid"
  | "zoom_refused"
  | "unavailable";

export type MeetingResult =
  | { ok: true; meeting: NotetakerMeeting | null }
  | { ok: false; problem: MeetingProblem; detail: string };

async function meetingCall(
  path: string,
  body: Record<string, unknown>,
  fetchImpl: Fetch,
): Promise<MeetingResult> {
  const cfg = config();
  if (!cfg) return { ok: false, problem: "unavailable", detail: "" };
  try {
    const res = await fetchImpl(`${cfg.url}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${cfg.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      // Zoom answers a meeting write in a few seconds; the gateway re-reads it.
      signal: AbortSignal.timeout(TIMEOUT_MS * 3),
    });
    const text = await res.text();
    let json: { meeting?: Record<string, unknown>; detail?: unknown } = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    if (res.ok)
      return {
        ok: true,
        meeting: json.meeting ? meetingFrom(json.meeting) : null,
      };
    const detail = str(json.detail);
    const problem: MeetingProblem =
      res.status === 400
        ? "invalid"
        : detail === "reconnect_required"
          ? "reconnect_required"
          : detail === "not_connected"
            ? "not_connected"
            : detail === "not_their_meeting"
              ? "not_their_meeting"
              : res.status === 502
                ? "zoom_refused"
                : "unavailable";
    console.error(`[COACH-NOTETAKER] ${path} answered ${res.status} ${detail}`);
    return {
      ok: false,
      problem,
      detail: detail.replace(/^zoom_refused:\s*/, ""),
    };
  } catch (err) {
    console.error(`[COACH-NOTETAKER] ${path} not delivered:`, err);
    return { ok: false, problem: "unavailable", detail: "" };
  }
}

/** Whose Zoom connection a change acts on: the signed-in account (a
 *  connection the portal tied to it, D32) and its own addresses, both checked
 *  by the caller. */
export interface Coach {
  userId: string;
  emails: string[];
}

const coachFields = (c: Coach) => ({ emails: c.emails, user_id: c.userId });

const classFields = (c: ClassMeeting) => ({
  topic: c.name,
  class_date: c.classDate ?? "",
  start_time: c.startTime ?? "",
  time_zone: c.timeZone ?? "",
  recurrence: c.recurrence,
});

/** Create a class's Zoom meeting in the coach's connected account (one of
 *  `emails`, the coach's own addresses, checked by the caller). */
export function notetakerCreateMeeting(
  coach: Coach,
  cls: ClassMeeting,
  fetchImpl: Fetch = fetch,
): Promise<MeetingResult> {
  return meetingCall(
    "/versemate/meetings",
    { ...coachFields(coach), ...classFields(cls) },
    fetchImpl,
  );
}

/** Reschedule (and rename) a class's Zoom meeting in the coach's account. */
export function notetakerUpdateMeeting(
  coach: Coach,
  meetingId: string,
  cls: ClassMeeting,
  fetchImpl: Fetch = fetch,
): Promise<MeetingResult> {
  return meetingCall(
    "/versemate/meetings/update",
    { ...coachFields(coach), meeting_id: meetingId, ...classFields(cls) },
    fetchImpl,
  );
}

/** Delete a class's Zoom meeting in the coach's account. */
export function notetakerDeleteMeeting(
  coach: Coach,
  meetingId: string,
  fetchImpl: Fetch = fetch,
): Promise<MeetingResult> {
  return meetingCall(
    "/versemate/meetings/delete",
    { ...coachFields(coach), meeting_id: meetingId },
    fetchImpl,
  );
}
