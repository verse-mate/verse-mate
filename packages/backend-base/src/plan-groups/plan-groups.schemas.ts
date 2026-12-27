import { t } from "elysia";
import { DateTime } from "../common/response-schemas";
import {
  PlanCardSchema,
  StartResponseSchema,
} from "../reading-plans/schemas/reading-plans-response.schema";

const LocalDate = t.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const Uuid = t.String({ format: "uuid" });

export const TodayQuery = t.Object({ today: LocalDate });
export const TodayBody = t.Object({ today: LocalDate });
export const JoinBody = t.Object({
  today: LocalDate,
  only_if_member: t.Optional(
    t.Boolean({
      description:
        "Asks whether the caller is already in the shared plan, and never puts them in it.",
    }),
  ),
});
export const GroupParams = t.Object({ groupId: Uuid });
export const RunParams = t.Object({ subscriptionId: Uuid });

export const StartWithFriendsBody = t.Object({
  slug: t.String({ minLength: 1, maxLength: 100 }),
  start_date: LocalDate,
  today: LocalDate,
});

const StringOrNull = t.Union([t.String(), t.Null()]);

const Person = t.Object({
  id: Uuid,
  first_name: StringOrNull,
  full_name: StringOrNull,
  picture: StringOrNull,
  hidden: t.Boolean(),
  you: t.Boolean(),
});

export const GroupResponse = t.Object({
  id: Uuid,
  slug: t.String(),
  start_date: t.String({ format: "date" }),
  host_id: Uuid,
  people: t.Array(
    t.Object({
      ...Person.properties,
      host: t.Boolean(),
      finished_days: t.Array(t.Integer()),
    }),
  ),
  invite_code: StringOrNull,
  comments: t.Union(
    [
      t.Array(t.Object({ day_number: t.Integer(), count: t.Integer() })),
      t.Null(),
    ],
    {
      description:
        "How many comments the caller can read on each day that has one, or null when this shared plan has no comments.",
    },
  ),
});

export const MemberParams = t.Object({ groupId: Uuid, userId: Uuid });

export const LeaveBody = t.Object({ delete_comments: t.Boolean() });

export const DayParams = t.Object({
  groupId: Uuid,
  day: t.Integer({ minimum: 1, maximum: 1000 }),
});

export const CommentBody = t.Object({ text: t.String({ maxLength: 5000 }) });

export const CommentResponse = t.Object({
  id: Uuid,
  person: Person,
  text: t.String(),
  sent_at: DateTime,
  status: t.Union([
    t.Literal("published"),
    t.Literal("waiting"),
    t.Literal("unsent"),
    t.Literal("refused"),
    t.Literal("removed"),
  ]),
});

export const CommentsResponse = t.Object({
  comments: t.Array(CommentResponse),
});

export const InvitationParams = t.Object({
  code: t.String({ minLength: 1, maxLength: 100 }),
});

export const InvitationResponse = t.Object({
  host_first_name: StringOrNull,
  plan: PlanCardSchema,
  start_date: t.String({ format: "date" }),
  people: t.Integer(),
  state: t.Union([t.Literal("open"), t.Literal("full")]),
});

export const StartWithFriendsResponse = t.Object({
  group: GroupResponse,
  ...StartResponseSchema.properties,
});

export const JoinResponse = t.Object({
  ...StartWithFriendsResponse.properties,
  joined: t.Boolean(),
  new_account: t.Boolean(),
});
