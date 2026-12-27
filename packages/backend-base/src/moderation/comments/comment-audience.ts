import type {
  Comments,
  NewComments,
} from "database/src/models/public/Comments";
import type { Conn } from "../moderation.db";

export type CommentPlace = Omit<
  NewComments,
  | "id"
  | "author_id"
  | "body"
  | "state"
  | "answered_late"
  | "answer_seen_at"
  | "created_at"
  | "published_at"
  | "approved_at"
>;

export interface CommentAudience {
  isIn(conn: Conn, personId: string, place: CommentPlace): Promise<boolean>;
  canWrite(conn: Conn, authorId: string, place: CommentPlace): Promise<boolean>;
  canSee(conn: Conn, viewerId: string, comment: Comments): Promise<boolean>;
  canSeePerson(
    conn: Conn,
    viewerId: string,
    personId: string,
  ): Promise<boolean>;
  before(conn: Conn, comment: Comments, limit: number): Promise<string[]>;
  publishedSince(conn: Conn, comment: Comments): Promise<Date | null>;
  announce(commentId: string): Promise<void>;
}

const nobody: CommentAudience = {
  isIn: async () => false,
  canWrite: async () => false,
  canSee: async () => false,
  canSeePerson: async () => false,
  before: async () => [],
  publishedSince: async () => null,
  announce: async () => {},
};

let audience = nobody;

export const commentAudience = () => audience;

export const setCommentAudience = (next: CommentAudience = nobody) => {
  audience = next;
};
