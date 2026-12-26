import { t } from "elysia";
import {
  COMMENT_REPORT_REASONS,
  PERSON_REPORT_REASONS,
} from "./moderation.rules";

const NOTE_LIMIT_IN_CODE_UNITS = 2000;

const Note = t.Optional(t.String({ maxLength: NOTE_LIMIT_IN_CODE_UNITS }));

export const CommentParams = t.Object({
  commentId: t.String({ format: "uuid" }),
});

export const PersonParams = t.Object({
  personId: t.String({ format: "uuid" }),
});

export const TermsBody = t.Object({ version: t.Integer() });

export const CommentReportBody = t.Object({
  reason: t.Union(COMMENT_REPORT_REASONS.map((reason) => t.Literal(reason))),
  note: Note,
});

export const PersonReportBody = t.Object({
  reason: t.Union(PERSON_REPORT_REASONS.map((reason) => t.Literal(reason))),
  note: Note,
});

export const LateHelpResponse = t.Object({ comments: t.Array(t.String()) });

export const Profile = t.Object({
  id: t.String(),
  first_name: t.Union([t.String(), t.Null()]),
  full_name: t.Union([t.String(), t.Null()]),
  picture: t.Union([t.String(), t.Null()]),
  hidden: t.Boolean(),
});

export const BlockedResponse = t.Object({ people: t.Array(Profile) });
