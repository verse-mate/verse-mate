import { t } from "elysia";
import {
  PlanCardSchema,
  StartResponseSchema,
} from "../reading-plans/schemas/reading-plans-response.schema";

const LocalDate = t.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const Uuid = t.String({ format: "uuid" });

export const TodayQuery = t.Object({ today: LocalDate });
export const TodayBody = t.Object({ today: LocalDate });
export const GroupParams = t.Object({ groupId: Uuid });
export const RunParams = t.Object({ subscriptionId: Uuid });

export const StartWithFriendsBody = t.Object({
  slug: t.String({ minLength: 1, maxLength: 100 }),
  start_date: LocalDate,
  today: LocalDate,
});

const StringOrNull = t.Union([t.String(), t.Null()]);

export const GroupResponse = t.Object({
  id: Uuid,
  slug: t.String(),
  start_date: t.String({ format: "date" }),
  host_id: Uuid,
  people: t.Array(
    t.Object({
      id: Uuid,
      first_name: StringOrNull,
      full_name: StringOrNull,
      picture: StringOrNull,
      hidden: t.Boolean(),
      host: t.Boolean(),
      finished_days: t.Array(t.Integer()),
    }),
  ),
  invite_code: StringOrNull,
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
