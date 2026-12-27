import { t } from "elysia";
import { DateTimeOrNull } from "../../common/response-schemas";

const LocalDate = t.String({ format: "date" });

export const PlanCardSchema = t.Object({
  slug: t.String(),
  title: t.String(),
  duration_days: t.Integer(),
  cover_style: t.String(),
});

export const CatalogResponseSchema = t.Object({
  language_code: t.String(),
  shelves: t.Array(
    t.Object({
      slug: t.String(),
      title: t.String(),
      plans: t.Array(PlanCardSchema),
    }),
  ),
});

export const SearchResponseSchema = t.Object({
  plans: t.Array(PlanCardSchema),
});

const DevotionalSegmentSchema = t.Object({
  position: t.Literal(0),
  kind: t.Literal("devotional"),
  label: t.String(),
});

const PassageSegmentSchema = t.Object({
  position: t.Integer(),
  kind: t.Literal("passage"),
  label: t.String(),
  book_id: t.Integer(),
  book_name: t.String(),
  chapter_start: t.Integer(),
  verse_start: t.Union([t.Integer(), t.Null()]),
  chapter_end: t.Integer(),
  verse_end: t.Union([t.Integer(), t.Null()]),
});

export const SegmentSchema = t.Union([
  DevotionalSegmentSchema,
  PassageSegmentSchema,
]);

export const PlanDetailResponseSchema = t.Object({
  slug: t.String(),
  title: t.String(),
  description: t.String(),
  duration_days: t.Integer(),
  cover_style: t.String(),
  language_code: t.String(),
  publisher_name: t.String(),
  publisher_url: t.Union([t.String(), t.Null()]),
  days: t.Array(
    t.Object({
      day_number: t.Integer(),
      title: t.String(),
      devotional: t.Union([
        t.Object({ text: t.String(), credit: t.String() }),
        t.Null(),
      ]),
      segments: t.Array(SegmentSchema),
    }),
  ),
});

export const ScheduleStatusSchema = t.Union([
  t.Object({ kind: t.Literal("on_track") }),
  t.Object({ kind: t.Literal("behind"), count: t.Integer() }),
  t.Object({ kind: t.Literal("ahead"), count: t.Integer() }),
]);

const StartsOn = t.Union([LocalDate, t.Null()], {
  description: "The plan's first day while it has not come, otherwise null.",
});

const GroupId = t.Union([t.String({ format: "uuid" }), t.Null()], {
  description: "The shared plan this run is in, or null when read alone.",
});

const RunStatusSchema = t.Union([t.Literal("active"), t.Literal("completed")]);

export const RunSummarySchema = t.Object({
  subscription_id: t.String({ format: "uuid" }),
  slug: t.String(),
  title: t.String(),
  duration_days: t.Integer(),
  cover_style: t.String(),
  status: RunStatusSchema,
  start_date: LocalDate,
  starts_on: StartsOn,
  day_due: t.Integer(),
  completed_days: t.Integer(),
  progress_percent: t.Integer(),
  schedule: t.Union([ScheduleStatusSchema, t.Null()]),
  group_id: GroupId,
  last_read_at: DateTimeOrNull,
  completed_at: DateTimeOrNull,
});

export const MyPlansResponseSchema = t.Object({
  active: t.Array(RunSummarySchema),
  completed: t.Array(RunSummarySchema),
  streak: t.Object({ current: t.Integer() }),
});

export const RunDetailResponseSchema = t.Object({
  subscription_id: t.String({ format: "uuid" }),
  slug: t.String(),
  title: t.String(),
  duration_days: t.Integer(),
  cover_style: t.String(),
  status: RunStatusSchema,
  start_date: LocalDate,
  starts_on: StartsOn,
  end_date: LocalDate,
  today: LocalDate,
  day_due: t.Integer(),
  completed_days: t.Integer(),
  progress_percent: t.Integer(),
  schedule: t.Union([ScheduleStatusSchema, t.Null()]),
  group_id: GroupId,
  removed_from: t.Union([t.String({ format: "uuid" }), t.Null()], {
    description:
      "The shared plan whose host removed the reader, until the app says it was shown. Null while the reader is in another one.",
  }),
  missed_days: t.Array(
    t.Object({ day_number: t.Integer(), date: LocalDate, title: t.String() }),
  ),
  completed_at: DateTimeOrNull,
  days: t.Array(
    t.Object({
      day_number: t.Integer(),
      date: LocalDate,
      title: t.String(),
      complete: t.Boolean(),
      ticked: t.Array(t.Integer()),
    }),
  ),
});

export const BadgeKindSchema = t.Union([
  t.Literal("plan_started"),
  t.Literal("plan_completed"),
]);

export const BadgesEarnedSchema = t.Array(
  t.Object({ kind: BadgeKindSchema, level: t.Integer() }),
);

export const StartResponseSchema = t.Object({
  run: RunDetailResponseSchema,
  badges_earned: BadgesEarnedSchema,
});

export const ProgressResponseSchema = t.Object({
  day_number: t.Integer(),
  ticked: t.Array(t.Integer()),
  day_complete: t.Boolean(),
  day_completed: t.Boolean(),
  plan_completed: t.Boolean(),
  badges_earned: BadgesEarnedSchema,
});

export const StreakResponseSchema = t.Object({
  current: t.Integer(),
  best: t.Integer(),
  today: LocalDate,
  last_seven: t.Array(t.Object({ date: LocalDate, read: t.Boolean() })),
});

export const BadgesResponseSchema = t.Object({
  badges: t.Array(
    t.Object({
      kind: BadgeKindSchema,
      count: t.Integer(),
      level: t.Union([t.Integer(), t.Null()]),
      next_level: t.Union([t.Integer(), t.Null()]),
      remaining: t.Union([t.Integer(), t.Null()]),
    }),
  ),
});
