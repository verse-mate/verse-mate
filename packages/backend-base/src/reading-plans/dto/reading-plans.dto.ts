import { t } from "elysia";

const Language = t.Optional(
  t.String({
    minLength: 2,
    maxLength: 10,
    description:
      "The language the app's own words are in, such as es or es-MX. A text that does not exist in it comes in English, and so does everything when it is left out.",
  }),
);

export const LanguageQueryDto = t.Object({ lang: Language });

export const SearchQueryDto = t.Object({
  q: t.String({ maxLength: 200 }),
  lang: Language,
});

export const SlugParamsDto = t.Object({
  slug: t.String({ minLength: 1, maxLength: 100 }),
});

const LocalDate = t.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });

export const TodayQueryDto = t.Object({ today: LocalDate });

export const RunQueryDto = t.Object({ today: LocalDate, lang: Language });

export const StopQueryDto = t.Object({
  today: LocalDate,
  delete_comments: t.Optional(t.Boolean()),
});

export const TodayBodyDto = t.Object({ today: LocalDate });

export const StartBodyDto = t.Object({
  slug: t.String({ minLength: 1, maxLength: 100 }),
  today: LocalDate,
});

export const ProgressBodyDto = t.Object({
  day_number: t.Integer({ minimum: 1 }),
  position: t.Integer({ minimum: 0 }),
  completed: t.Boolean(),
  today: LocalDate,
});

export const RunParamsDto = t.Object({
  subscriptionId: t.String({ format: "uuid" }),
});
