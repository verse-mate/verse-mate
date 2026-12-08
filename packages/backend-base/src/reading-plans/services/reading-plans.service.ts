import { NotFoundError } from "../../common/errors";
import type { db } from "../../shared/shared.plugin";
import { passageLabel } from "../passage-label";
import {
  type DayRow,
  ReadingPlansRepository,
  type SegmentRow,
} from "../repository/reading-plans.repository";

const DEVOTIONAL_LABEL = "Devotional";

const card = (plan: {
  slug: string;
  title: string;
  duration_days: number;
  cover_style: string;
}) => ({
  slug: plan.slug,
  title: plan.title,
  duration_days: plan.duration_days,
  cover_style: plan.cover_style,
});

function daySegments(day: DayRow, segments: SegmentRow[]) {
  const passages = segments.map((segment) => ({
    position: segment.position,
    kind: "passage" as const,
    label: passageLabel(segment),
    book_id: segment.book_id,
    book_name: segment.book_name,
    chapter_start: segment.chapter_start,
    verse_start: segment.verse_start,
    chapter_end: segment.chapter_end,
    verse_end: segment.verse_end,
  }));
  return day.devotional_text === null
    ? passages
    : [
        {
          position: 0 as const,
          kind: "devotional" as const,
          label: DEVOTIONAL_LABEL,
        },
        ...passages,
      ];
}

export class ReadingPlansService {
  readonly repository: ReadingPlansRepository;

  constructor(database: db) {
    this.repository = new ReadingPlansRepository(database);
  }

  async catalog(lang?: string) {
    const language = await this.repository.catalogLanguage(lang);
    return {
      language_code: language,
      shelves: await this.repository.shelves(language),
    };
  }

  async search(query: string, lang?: string) {
    const words = query.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return { plans: [] };
    const language = await this.repository.catalogLanguage(lang);
    const plans = await this.repository.search(language, words);
    return { plans: plans.map(card) };
  }

  async plan(slug: string) {
    const plan = await this.repository.planBySlug(slug);
    if (!plan) throw new NotFoundError("No reading plan has that name");
    const [days, segments] = await Promise.all([
      this.repository.days(plan.plan_id),
      this.repository.segments(plan.plan_id),
    ]);
    const byDay = Map.groupBy(segments, (segment) => segment.day_number);
    return {
      ...card(plan),
      description: plan.description,
      language_code: plan.language_code,
      publisher_name: plan.publisher_name,
      publisher_url: plan.publisher_url,
      days: days.map((day) => ({
        day_number: day.day_number,
        title: day.title,
        devotional:
          day.devotional_text === null
            ? null
            : {
                text: day.devotional_text,
                credit: day.devotional_credit ?? "",
              },
        segments: daySegments(day, byDay.get(day.day_number) ?? []),
      })),
    };
  }
}
