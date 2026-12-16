import { NOTETAKER_URL } from "./coach-notetaker";

/**
 * The notetaker switches and their settings: COACH_NOTETAKER_SHADOW and
 * COACH_NOTETAKER_LIVE with the gateway connection both need, the start date,
 * the hold window and the alert address. Kept apart from the exports client so
 * the upload and archive services can read a switch without importing it.
 */

export const COACH_NOTETAKER_SHADOW = "COACH_NOTETAKER_SHADOW";
export const NOTETAKER_EXPORT_TOKEN = "NOTETAKER_EXPORT_TOKEN";
export const COACH_NOTETAKER_SINCE = "COACH_NOTETAKER_SINCE";
export const COACH_NOTETAKER_LIVE = "COACH_NOTETAKER_LIVE";
export const COACH_NOTETAKER_HOLD_HOURS = "COACH_NOTETAKER_HOLD_HOURS";
export const COACH_NOTETAKER_ALERT_EMAIL = "COACH_NOTETAKER_ALERT_EMAIL";

export interface NotetakerShadowConfig {
  /** The gateway, no trailing slash. https, default port. */
  url: string;
  /** Its host name, the only one the shadow's archive fetches video from. */
  host: string;
  token: string;
  since: string;
}

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(value: string): boolean {
  if (!CALENDAR_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

/** COACH_NOTETAKER_SINCE when it reads as a date, else null. */
export function notetakerSinceSetting(): string | null {
  const since = (process.env[COACH_NOTETAKER_SINCE] ?? "").trim();
  return isCalendarDate(since) ? since : null;
}

function notetakerConnection(
  flag: string | null,
  tag: string,
  quiet = false,
): NotetakerShadowConfig | null {
  if (flag !== null) {
    const on = (process.env[flag] ?? "").trim().toLowerCase();
    if (on !== "true") return null;
  }
  const off = (why: string) => {
    if (!quiet) console.error(`[${tag}] on, but not running: ${why}`);
    return null;
  };
  const url = (process.env[NOTETAKER_URL] ?? "").trim().replace(/\/+$/, "");
  const token = (process.env[NOTETAKER_EXPORT_TOKEN] ?? "").trim();
  if (!url || !token)
    return off(
      `${NOTETAKER_URL} and ${NOTETAKER_EXPORT_TOKEN} must both be set`,
    );
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (!parsed) return off(`${NOTETAKER_URL} is not a URL`);
  // The token travels with every request, and the archive fetches video only
  // over https on the default port.
  if (parsed.protocol !== "https:" || parsed.port !== "")
    return off(`${NOTETAKER_URL} must be https on the default port`);
  if (parsed.search || parsed.username || parsed.password)
    return off(`${NOTETAKER_URL} must carry no query or credentials`);
  const since = notetakerSinceSetting();
  if (!since)
    return off(`${COACH_NOTETAKER_SINCE} must be a date like 2026-12-01`);
  return {
    url,
    host: parsed.hostname.toLowerCase(),
    token,
    since,
  };
}

/**
 * The shadow's settings, or null when it is off.
 *
 * Switched on but misconfigured is also null, and says why on every tick: a
 * shadow that silently records nothing reads exactly like a quiet week. An
 * unreadable COACH_NOTETAKER_SINCE keeps it off rather than falling back to
 * the whole backlog, which is the expensive mistake.
 */
export function notetakerShadowConfig(): NotetakerShadowConfig | null {
  return notetakerConnection(COACH_NOTETAKER_SHADOW, "COACH_NOTETAKER_SHADOW");
}

/**
 * The live switch's settings, or null when it is off. It needs the shadow's
 * connection settings and a start date, so turning it on never delivers the
 * gateway's backlog; without them it counts as off and says why on every run.
 */
export function notetakerLiveConfig(
  quiet = false,
): NotetakerShadowConfig | null {
  return notetakerConnection(
    COACH_NOTETAKER_LIVE,
    "COACH_NOTETAKER_LIVE",
    quiet,
  );
}

export const notetakerLiveOn = (): boolean =>
  notetakerLiveConfig(true) !== null;

/**
 * The gateway's connection settings whatever the switches say, or null when
 * they are incomplete. With the live switch turned off, copies recorded while
 * it was on still need the gateway to be retrieved.
 */
export const notetakerGatewayConfig = (): NotetakerShadowConfig | null =>
  notetakerConnection(null, "COACH_NOTETAKER", true);

export const DEFAULT_HOLD_HOURS = 6;

/** How long a Fireflies copy waits for the notetaker's; 6 when unreadable. */
export function notetakerHoldHours(): number {
  const hours = Number((process.env[COACH_NOTETAKER_HOLD_HOURS] ?? "").trim());
  return Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_HOLD_HOURS;
}

export function notetakerAlertEmail(): string | null {
  const email = (process.env[COACH_NOTETAKER_ALERT_EMAIL] ?? "")
    .trim()
    .toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
