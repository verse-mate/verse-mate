import type {
  Comments,
  NewComments,
} from "database/src/models/public/Comments";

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
  canWrite(authorId: string, place: CommentPlace): Promise<boolean>;
  canSee(viewerId: string, comment: Comments): Promise<boolean>;
  canSeePerson(viewerId: string, personId: string): Promise<boolean>;
  before(comment: Comments, limit: number): Promise<string[]>;
  publishedSince(comment: Comments): Promise<Date | null>;
}

const nobody: CommentAudience = {
  canWrite: async () => false,
  canSee: async () => false,
  canSeePerson: async () => false,
  before: async () => [],
  publishedSince: async () => null,
};

let audience = nobody;

export const commentAudience = () => audience;

export const setCommentAudience = (next: CommentAudience = nobody) => {
  audience = next;
};
