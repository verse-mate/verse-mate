import type { Comments } from "database/src/models/public/Comments";
import { NotFoundError } from "../common/errors";
import { visibleTo } from "../moderation/comments/comment-visibility";
import type { CommentsService } from "../moderation/comments/comments.service";
import {
  profileHidden,
  profileSeenBy,
} from "../moderation/people/public-profile";
import type { db } from "../shared/shared.plugin";
import type { DayOfGroup, GroupAudience } from "./group-audience";

const MOST_COMMENTS = 500;

export type ShownState =
  | "published"
  | "waiting"
  | "unsent"
  | "refused"
  | "removed";

export class GroupComments {
  constructor(
    private readonly database: db,
    private readonly audience: GroupAudience,
    private readonly comments: Pick<CommentsService, "send">,
  ) {}

  private get conn() {
    return this.database.getOrCreateConnection();
  }

  async read(viewerId: string, place: DayOfGroup) {
    if (!(await this.audience.canSee(this.conn, viewerId, place)))
      throw new NotFoundError("There is no such conversation");
    const rows = await this.rows
      .where("group_id", "=", place.group_id)
      .where("day_number", "=", place.day_number)
      .where(visibleTo(viewerId))
      .orderBy("comments.created_at", "desc")
      .orderBy("comments.id", "desc")
      .limit(MOST_COMMENTS)
      .execute();
    return { comments: rows.reverse().map((row) => shown(viewerId, row)) };
  }

  async send(authorId: string, text: string, place: DayOfGroup) {
    const { id } = await this.comments.send(authorId, text, place);
    const row = await this.rows
      .where("comments.id", "=", id)
      .executeTakeFirst();
    if (!row) throw new NotFoundError("There is no such comment");
    return shown(authorId, row);
  }

  async countsFor(viewerId: string, group: { id: string; host_id: string }) {
    if (!(await this.audience.isOpen(this.conn, group.host_id))) return null;
    const rows = await this.conn
      .selectFrom("comments")
      .select("day_number")
      .select((eb) => eb.cast<number>(eb.fn.countAll(), "integer").as("count"))
      .where("group_id", "=", group.id)
      .where(visibleTo(viewerId))
      .groupBy("day_number")
      .orderBy("day_number")
      .execute();
    return rows;
  }

  private get rows() {
    return this.conn
      .selectFrom("comments")
      .innerJoin("user", "user.id", "comments.author_id")
      .select(["comments.id", "comments.body", "comments.state"])
      .select("comments.created_at")
      .select(["comments.author_id", "firstName", "lastName", "imageSrc"])
      .select(profileHidden.as("hidden"));
  }
}

type Row = Pick<
  Comments,
  "id" | "body" | "state" | "created_at" | "author_id"
> & {
  firstName: string;
  lastName: string;
  imageSrc: string | null;
  hidden: boolean;
};

const shown = (
  viewerId: string,
  { id, body, state, created_at, ...by }: Row,
) => ({
  id,
  person: profileSeenBy(viewerId, { ...by, id: by.author_id }),
  text: body,
  sent_at: created_at.toISOString(),
  status: state as ShownState,
});
