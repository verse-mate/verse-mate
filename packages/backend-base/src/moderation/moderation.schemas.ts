import { t } from "elysia";
import { DateTime, DateTimeOrNull } from "../common/response-schemas";
import {
  COMMENT_REPORT_REASONS,
  DECISIONS,
  ITEM_KINDS,
  PERSON_REPORT_REASONS,
} from "./moderation.rules";

const NOTE_LIMIT_IN_CODE_UNITS = 2000;

const oneOf = <T extends string>(values: readonly T[]) =>
  t.Union(values.map((value) => t.Literal(value))) as unknown as ReturnType<
    typeof t.Unsafe<T>
  >;

const Note = t.Optional(t.String({ maxLength: NOTE_LIMIT_IN_CODE_UNITS }));

export const CommentParams = t.Object({
  commentId: t.String({ format: "uuid" }),
});

export const PersonParams = t.Object({
  personId: t.String({ format: "uuid" }),
});

export const TermsBody = t.Object({ version: t.Integer() });

export const CommentReportBody = t.Object({
  reason: oneOf(COMMENT_REPORT_REASONS),
  note: Note,
});

export const PersonReportBody = t.Object({
  reason: oneOf(PERSON_REPORT_REASONS),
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

const TextOrNull = t.Union([t.String(), t.Null()]);

const DecisionName = oneOf(DECISIONS);

const Kind = oneOf(ITEM_KINDS);

const byStaff = { by: TextOrNull, at: DateTime };

const MadeDecision = t.Object({
  decision: DecisionName,
  wrote: t.Union([t.Boolean(), t.Null()]),
  stopped: t.Boolean(),
  by: TextOrNull,
  at: DateTime,
});

const ItemRow = t.Object({
  id: t.String(),
  kind: Kind,
  urgent: t.Boolean(),
  covered: t.Boolean(),
  name: TextOrNull,
  rule: TextOrNull,
  reasons: t.Array(t.String()),
  opened_at: DateTime,
  decided_at: DateTimeOrNull,
  erased_at: DateTimeOrNull,
  last: t.Union([MadeDecision, t.Null()]),
});

export const ItemParams = t.Object({ itemId: t.String({ format: "uuid" }) });

export const CountResponse = t.Object({
  waiting: t.Integer(),
  urgent: t.Integer(),
});

export const QueueResponse = t.Object({ items: t.Array(ItemRow) });

const CURSOR = "^$|^[0-9TZ:.-]{24}_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$";

export const DecidedBody = t.Object({
  search: t.Optional(t.String({ maxLength: 320 })),
  before: t.Optional(t.String({ pattern: CURSOR })),
});

export const DecidedResponse = t.Object({
  items: t.Array(ItemRow),
  next: TextOrNull,
});

export const Item = t.Object({
  id: t.String(),
  state: t.String(),
  kind: Kind,
  urgent: t.Boolean(),
  covered: t.Boolean(),
  opened_at: DateTime,
  sent_at: DateTimeOrNull,
  person: t.Union([
    t.Object({
      id: TextOrNull,
      name: t.String(),
      email: t.String(),
      picture: TextOrNull,
      since: DateTimeOrNull,
      stopped: t.Union([t.Object(byStaff), t.Null()]),
      hidden: t.Union([
        t.Object({ ...byStaff, from_this_item: t.Boolean() }),
        t.Null(),
      ]),
    }),
    t.Null(),
  ]),
  about_you: t.Boolean(),
  body: TextOrNull,
  language: TextOrNull,
  rule: TextOrNull,
  comment_gone_at: DateTimeOrNull,
  writer_left: t.Boolean(),
  published_since: DateTimeOrNull,
  seen_by_others: t.Boolean(),
  hidden_by_check: t.Boolean(),
  erased_at: DateTimeOrNull,
  reporters: t.Integer(),
  reports: t.Array(
    t.Object({ reason: t.String(), note: TextOrNull, at: DateTime }),
  ),
  before: t.Array(t.Object({ name: t.String(), body: t.String() })),
  earlier: t.Array(
    t.Object({
      what: oneOf([...DECISIONS, "allowed", "shown"] as const),
      by: TextOrNull,
      at: DateTime,
      wrote: t.Optional(t.Union([t.Boolean(), t.Null()])),
      stopped: t.Optional(t.Boolean()),
      item_id: t.Optional(t.String()),
      this_comment: t.Optional(t.Boolean()),
    }),
  ),
  decisions: t.Array(MadeDecision),
  choices: t.Array(DecisionName),
  asks_wrote: t.Boolean(),
  can_stop: t.Boolean(),
});

export const DecisionBody = t.Object({
  state: t.String({ maxLength: 100 }),
  decision: DecisionName,
  wrote: t.Optional(t.Boolean()),
  stop_reason: t.Optional(t.String({ maxLength: NOTE_LIMIT_IN_CODE_UNITS })),
});

export const DecisionResponse = t.Object({
  applied: t.Boolean(),
  item: Item,
});

const RestrictedPerson = {
  person: t.Object({ id: t.String(), name: t.String(), email: t.String() }),
  by: TextOrNull,
  at: DateTime,
  about_you: t.Boolean(),
};

export const RestrictedResponse = t.Object({
  stopped: t.Array(t.Object({ ...RestrictedPerson, reason: t.String() })),
  hidden: t.Array(t.Object(RestrictedPerson)),
});
