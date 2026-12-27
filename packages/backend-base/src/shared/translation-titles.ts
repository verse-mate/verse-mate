import type { db } from "./shared.plugin";

const IN_ENGLISH: Record<string, string> = {
  summary: "# Overview {Book} {chapterNumber}",
  byline: "# Verse Analysis {Book} {chapterNumber}",
  detailed: "# In-depth Analysis {Book} {chapterNumber}",
};

export async function titlesIn(db: db, languageCode: string) {
  const saved = await db
    .getOrCreateConnection()
    .selectFrom("translation_templates")
    .where("language_code", "=", languageCode)
    .select(["type", "title_template"])
    .execute();
  const templates = new Map<string, string>(
    saved.map(({ type, title_template }) => [String(type), title_template]),
  );

  return (type: string, bookName: string, chapterNumber: number) =>
    (templates.get(type) || IN_ENGLISH[type] || "# {Book} {chapterNumber}")
      .replaceAll("{Book}", bookName)
      .replaceAll("{chapterNumber}", String(chapterNumber));
}
