import { t } from "elysia";

const Language = t.Optional(t.String({ minLength: 2, maxLength: 10 }));

export const CatalogQueryDto = t.Object({ lang: Language });

export const SearchQueryDto = t.Object({
  q: t.String({ maxLength: 200 }),
  lang: Language,
});

export const SlugParamsDto = t.Object({
  slug: t.String({ minLength: 1, maxLength: 100 }),
});
