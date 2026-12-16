import { sql } from "kysely";

import type { db } from "../shared/shared.plugin";
import { NOTETAKER_SOURCE } from "./coach-session-state";
import type { CoachMailer, CoachSendResult } from "./coach.service";
import { notetakerAlertEmail } from "./notetaker-exports.client";

/**
 * The alert for a notetaker copy that could not become a report (retrieval
 * failed for good, or scoring did). It goes to the notetaker's operator
 * (COACH_NOTETAKER_ALERT_EMAIL) and to VerseMate's admins, never to a leader,
 * and carries the session id, the class id, the date and the reason, with no
 * leader name and no transcript: the operator runs the bot that joined the
 * class, so that is all they need. Sent once per session, whether or not a
 * Fireflies copy of the class meeting exists, in the parallel run too.
 */

export interface NotetakerAlertResult {
  alerted: number;
  failed: number;
}

export async function alertNotetakerFailures(
  database: db,
  mailer: CoachMailer,
): Promise<NotetakerAlertResult> {
  const conn = database.getOrCreateConnection();
  const failed = await conn
    .selectFrom("coach_intake_sessions")
    .select([
      "source_session_id",
      "class_key",
      "state",
      "retry_count",
      "hold_reason",
    ])
    .select(sql<string>`to_char(session_date, 'YYYY-MM-DD')`.as("date"))
    .where("source", "=", NOTETAKER_SOURCE)
    .where("shadow", "=", false)
    .where("state", "in", ["retrieval_failed", "scoring_failed"])
    .where("alerted_at", "is", null)
    .orderBy("observed_at")
    .execute();
  const result: NotetakerAlertResult = { alerted: 0, failed: 0 };
  if (failed.length === 0) return result;

  const operator = notetakerAlertEmail();
  if (!operator)
    console.error(
      "[COACH-NOTETAKER] COACH_NOTETAKER_ALERT_EMAIL is not set to an address: the alert reaches the admins only",
    );
  const admins = (
    await conn.selectFrom("coach_admins").select("email").execute()
  ).map((a) => a.email.trim().toLowerCase());
  const recipients = [
    ...new Set([...(operator ? [operator] : []), ...admins]),
  ].filter(Boolean);

  for (const session of failed) {
    const classId = session.class_key
      ? session.class_key.slice(session.class_key.indexOf(":") + 1)
      : "not established";
    const reason =
      session.hold_reason ??
      (session.state === "scoring_failed"
        ? `scoring failed after ${session.retry_count} attempts`
        : "the recording could not be retrieved");
    const text = [
      "A notetaker copy could not become a report.",
      `Session: ${session.source_session_id}`,
      `Class: ${classId}`,
      `Date: ${session.date}`,
      `Reason: ${reason}`,
    ].join("\n");
    let sent = 0;
    for (const email of recipients) {
      try {
        const outcome = (await mailer.sendEmail({
          subject: `Notetaker recording could not become a report: ${session.date}`,
          to: { name: "Notetaker alert", email },
          text,
        })) as CoachSendResult | undefined;
        if (outcome?.delivered !== false) sent += 1;
      } catch (error) {
        console.error(
          `[COACH-NOTETAKER] alert for ${session.source_session_id} failed:`,
          error,
        );
      }
    }
    if (sent === 0) {
      result.failed += 1;
      continue;
    }
    await conn
      .updateTable("coach_intake_sessions")
      .set({ alerted_at: sql`NOW()` })
      .where("source_session_id", "=", session.source_session_id)
      .execute();
    result.alerted += 1;
  }
  return result;
}
