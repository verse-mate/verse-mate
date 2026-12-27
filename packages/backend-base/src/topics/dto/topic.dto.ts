import { t } from "elysia";

export const TopicDto = t.Object({
  name: t.String(),
  description: t.Optional(t.Union([t.String(), t.Null()])),
  category: t.String(),
  slug: t.Optional(t.String()),
  sort_order: t.Optional(t.Union([t.Number(), t.Null()])),
  is_active: t.Optional(t.Boolean()),
});

export const UpdateTopicDto = t.Object({
  name: t.Optional(t.String()),
  description: t.Optional(t.Union([t.String(), t.Null()])),
  category: t.Optional(t.String()),
  slug: t.Optional(t.String()),
  sort_order: t.Optional(t.Union([t.Number(), t.Null()])),
  is_active: t.Optional(t.Boolean()),
});
