import { FEATURE_FLAGS } from "../feature-flags/feature-flags.registry";
import { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import type { CommentAudience } from "../moderation/comments/comment-audience";
import type { Conn } from "../moderation/moderation.db";
import type { cache } from "../shared/shared.plugin";
import { isMember } from "./membership";
import { noticeJobs } from "./notices/notice-jobs";

export interface DayOfGroup {
  group_id: string;
  day_number: number;
}

export class GroupAudience implements CommentAudience {
  constructor(private readonly cache: cache) {}

  isOpen(conn: Conn, hostId: string): Promise<boolean> {
    return new FeatureFlagsService(
      { getOrCreateConnection: () => conn },
      this.cache,
    ).isOn(FEATURE_FLAGS.PLAN_COMMENTS, hostId);
  }

  isIn(conn: Conn, personId: string, { group_id }: DayOfGroup) {
    return isMember(conn, group_id, personId);
  }

  async canWrite(conn: Conn, authorId: string, place: DayOfGroup) {
    const seat = await conn
      .selectFrom("plan_group_members")
      .innerJoin("plan_groups", "plan_groups.id", "plan_group_members.group_id")
      .innerJoin(
        "reading_plans",
        "reading_plans.plan_id",
        "plan_groups.plan_id",
      )
      .select("plan_groups.host_id")
      .where("group_id", "=", place.group_id)
      .where("user_id", "=", authorId)
      .where("left_at", "is", null)
      .where("duration_days", ">=", place.day_number)
      .forShare("plan_group_members")
      .executeTakeFirst();
    return seat !== undefined && this.isOpen(conn, seat.host_id);
  }

  async canSee(conn: Conn, viewerId: string, { group_id }: DayOfGroup) {
    const seat = await conn
      .selectFrom("plan_group_members")
      .innerJoin("plan_groups", "plan_groups.id", "plan_group_members.group_id")
      .select("host_id")
      .where("group_id", "=", group_id)
      .where("user_id", "=", viewerId)
      .where("left_at", "is", null)
      .executeTakeFirst();
    return seat !== undefined && this.isOpen(conn, seat.host_id);
  }

  async canSeePerson(conn: Conn, viewerId: string, personId: string) {
    const mine = conn
      .selectFrom("plan_group_members")
      .select("group_id")
      .where("user_id", "=", viewerId)
      .where("left_at", "is", null);
    const met = await conn
      .selectFrom("user")
      .select("id")
      .where("id", "=", personId)
      .where((eb) =>
        eb.or([
          eb.exists(
            eb
              .selectFrom("plan_group_members as theirs")
              .select("theirs.user_id")
              .where("theirs.user_id", "=", personId)
              .where("theirs.left_at", "is", null)
              .where("theirs.group_id", "in", mine),
          ),
          eb.exists(
            eb
              .selectFrom("comments")
              .select("comments.id")
              .where("comments.author_id", "=", personId)
              .where("comments.state", "=", "published")
              .where("comments.group_id", "in", mine),
          ),
        ]),
      )
      .executeTakeFirst();
    return met !== undefined;
  }

  async before(
    conn: Conn,
    comment: DayOfGroup & { id: string; created_at: Date },
    limit: number,
  ) {
    const rows = await this.publishedOn(conn, comment)
      .select("id")
      .where("id", "!=", comment.id)
      .where("created_at", "<=", comment.created_at)
      .orderBy("created_at", "desc")
      .limit(limit)
      .execute();
    return rows.map(({ id }) => id).reverse();
  }

  async publishedSince(
    conn: Conn,
    comment: DayOfGroup & { author_id: string; created_at: Date },
  ) {
    const later = await this.publishedOn(conn, comment)
      .select("created_at")
      .where("author_id", "=", comment.author_id)
      .where("created_at", ">", comment.created_at)
      .orderBy("created_at", "desc")
      .limit(1)
      .executeTakeFirst();
    return later?.created_at ?? null;
  }

  announce(commentId: string) {
    return noticeJobs.tell({ kind: "wrote", comment_id: commentId });
  }

  private publishedOn(conn: Conn, { group_id, day_number }: DayOfGroup) {
    return conn
      .selectFrom("comments")
      .where("group_id", "=", group_id)
      .where("day_number", "=", day_number)
      .where("state", "=", "published");
  }
}
