import { sql } from "kysely";

import { CoachReshareRequest, render } from "../../../emails";
import type { db } from "../shared/shared.plugin";
import { coachPipelineLive } from "./coach-cutover";
import { headerText, isPlaceholderAddress } from "./coach-delivery.service";
import { isGroupAddress } from "./coach-rotating.service";
import { NOTETAKER_SOURCE } from "./coach-session-state";
import type { CoachMailer, CoachSendResult } from "./coach.service";

/**
 * Sending a re-share request (change: port-coach-pipeline, task 6.3b).
 *
 * Mailgun is the only channel left: the coach mailbox that sent this on the
 * retired host went with the email path (design D6). The send is recorded
 * against the pending request, so an admin surface can show what was asked and
 * when, and nobody sends the same request twice by accident.
 */

export type ReshareRefusal =
  | "parallel-run"
  | "parallel-run-session"
  | "superseded"
  | "unknown-session"
  | "not-pending"
  | "already-asked"
  | "no-leader-address"
  | "placeholder-address"
  | "group-address"
  | "send-failed";

export interface ReshareSendResult {
  sent: boolean;
  refusal?: ReshareRefusal;
  copyOfRecord?: string;
  to?: string;
  error?: string;
}

export class CoachReshareService {
  constructor(
    private readonly db: db,
    private readonly mailer: CoachMailer,
  ) {}

  /**
   * Ask the leader to re-share one session's recording.
   *
   * Guarded to the program admin by its caller (the route), because it emails a
   * leader: an unguarded endpoint would let anyone who knows a session id send
   * mail in VerseMate's name.
   */
  async send(sourceSessionId: string): Promise<ReshareSendResult> {
    if (!coachPipelineLive()) return { sent: false, refusal: "parallel-run" };
    const conn = this.db.getOrCreateConnection();

    const session = await conn
      .selectFrom("coach_intake_sessions")
      .select([
        "source_session_id",
        "coach_id",
        "title",
        "state",
        "retry_count",
        "reshare_requested_at",
        "reshare_resolved_at",
        "reshare_sent_at",
        "parallel_run",
        "shadow",
        "source",
        "fallback_of",
      ])
      .select(sql<string>`to_char(session_date, 'YYYY-MM-DD')`.as("date"))
      .where("source_session_id", "=", sourceSessionId)
      .executeTakeFirst();
    if (!session) return { sent: false, refusal: "unknown-session" };
    if (session.fallback_of)
      return {
        sent: false,
        refusal: "superseded",
        copyOfRecord: session.fallback_of,
      };
    // A notetaker session's recording is ours to fetch again, never the
    // leader's to re-share.
    if (session.parallel_run || session.shadow)
      return { sent: false, refusal: "parallel-run-session" };
    if (session.source === NOTETAKER_SOURCE)
      return { sent: false, refusal: "not-pending" };

    // Only a session that actually ran out of retries. Sending on any other
    // state would ask a leader to re-share a recording the system either
    // already has or has not finished trying for.
    const pending =
      session.state === "retrieval_failed" &&
      session.reshare_requested_at !== null &&
      session.reshare_resolved_at === null;
    if (!pending) return { sent: false, refusal: "not-pending" };

    // Already asked? A successful send used only to refresh
    // `reshare_requested_at`, which leaves every part of `pending` still true,
    // so a second click on the admin surface emailed the leader again. The
    // module's own claim that "nobody sends the same request twice by accident"
    // was unimplemented until this check existed. `reshare_sent_at` is the
    // resolution timestamp's sibling.
    if (session.reshare_sent_at !== null) {
      return { sent: false, refusal: "already-asked" };
    }

    const leader = session.coach_id
      ? await conn
          .selectFrom("coach_leaders")
          .select(["name", "email"])
          .where("slug", "=", session.coach_id)
          .executeTakeFirst()
      : undefined;
    if (!leader?.email) return { sent: false, refusal: "no-leader-address" };
    if (isPlaceholderAddress(leader.email))
      return { sent: false, refusal: "placeholder-address", to: leader.email };
    if (await isGroupAddress(this.db, leader.email))
      return { sent: false, refusal: "group-address", to: leader.email };

    const sessionLabel = `${session.title || "the session"} — ${session.date}`;
    const html = await render(
      CoachReshareRequest({
        name: leader.name,
        sessionLabel,
        attempts: session.retry_count,
      }),
    );

    const result = (await this.mailer.sendEmail({
      subject: headerText(
        `Could you re-share the recording for ${sessionLabel}?`,
      ),
      to: { name: leader.name, email: leader.email },
      text: `We could not retrieve the recording for ${sessionLabel} after ${session.retry_count} attempts. Please reply with a shareable link.`,
      html,
    })) as CoachSendResult | undefined;

    if (result?.delivered !== true) {
      // NOT recorded as sent. A request the leader never received, marked as
      // asked, is how a session waits forever on a reply nobody was invited to
      // give.
      return {
        sent: false,
        refusal: "send-failed",
        to: leader.email,
        error: result?.error,
      };
    }

    await conn
      .updateTable("coach_intake_sessions")
      .set({ reshare_sent_at: sql`NOW()`, updated_at: sql`NOW()` })
      .where("source_session_id", "=", sourceSessionId)
      .execute();

    return { sent: true, to: leader.email };
  }
}
