import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "database";
import ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import { BibleRepository } from "./repository/bible.repository";
import { BibleService } from "./services/bible.service";

const LANG = "zz-Stats";
const NOT_A_LANGUAGE = "zz_not_one";
const LONG_AGO = "2020-01-01T00:00:00Z";

describe("the date a language's commentaries last changed", () => {
  const connection = db.getOrCreateConnection();
  const repository = new BibleRepository(db);
  const service = new BibleService(db, repository);
  let chapterId: number;

  const addText = (version: number, isActive: boolean, language = LANG) =>
    connection
      .insertInto("explanations")
      .values({
        type: ExplanationTypeEnum.summary,
        explanation: `text ${version}`,
        chapter_id: chapterId,
        version,
        is_active: isActive,
        created_by_admin: version === 1,
        language_code: language,
      })
      .execute();

  const removeTexts = () =>
    connection
      .deleteFrom("explanations")
      .where("language_code", "in", [LANG, NOT_A_LANGUAGE])
      .execute();

  const setChanged = () =>
    connection
      .updateTable("explanation_languages")
      .set({ updated_at: LONG_AGO })
      .where("language_code", "=", LANG)
      .execute();

  const hasMoved = async () => {
    const { moved } = await connection
      .selectFrom("explanation_languages")
      .select((eb) =>
        eb("updated_at", ">", eb.val(new Date("2021-01-01"))).as("moved"),
      )
      .where("language_code", "=", LANG)
      .executeTakeFirstOrThrow();
    return moved;
  };

  beforeAll(async () => {
    const chapter = await connection
      .selectFrom("chapters")
      .select("chapter_id")
      .where("book_id", "=", 1)
      .where("chapter_number", "=", 1)
      .executeTakeFirstOrThrow();
    chapterId = chapter.chapter_id;
    await removeTexts();
    await addText(1, false);
    await addText(2, true);
    await connection
      .updateTable("explanations")
      .set({ created_at: "2019-01-01T00:00:00Z" })
      .where("language_code", "=", LANG)
      .execute();
    await service.refreshLanguageStats();
  });

  afterAll(async () => {
    await removeTexts();
    await connection
      .deleteFrom("explanation_languages")
      .where("language_code", "in", [LANG, NOT_A_LANGUAGE])
      .execute();
  });

  it("stays when the stats are refreshed and no text changed", async () => {
    await setChanged();
    await service.refreshLanguageStats();
    expect(await hasMoved()).toBe(false);
  });

  it("moves when a text was added", async () => {
    await addText(3, false);
    await setChanged();
    await service.refreshLanguageStats();
    expect(await hasMoved()).toBe(true);
  });

  it("moves when a text was removed", async () => {
    await connection
      .deleteFrom("explanations")
      .where("language_code", "=", LANG)
      .where("version", "=", 3)
      .execute();
    await setChanged();
    await service.refreshLanguageStats();
    expect(await hasMoved()).toBe(true);
  });

  it("moves when one text replaced another", async () => {
    await addText(3, false);
    await service.refreshLanguageStats();
    await connection
      .deleteFrom("explanations")
      .where("language_code", "=", LANG)
      .where("version", "=", 3)
      .execute();
    await addText(4, false);
    await setChanged();
    await service.refreshLanguageStats();
    expect(await hasMoved()).toBe(true);
  });

  it("counts every language when one code is not a language", async () => {
    await addText(1, true, NOT_A_LANGUAGE);
    await service.refreshLanguageStats();
    const { name } = await connection
      .selectFrom("explanation_languages")
      .select("name")
      .where("language_code", "=", NOT_A_LANGUAGE)
      .executeTakeFirstOrThrow();
    expect(name).toBe(NOT_A_LANGUAGE);
  });

  it("moves when an admin puts an older text back", async () => {
    await setChanged();
    await repository.setSpecificExplanationVersionAsActive({
      language_code: LANG,
      chapterIds: [chapterId],
      version: 1,
    });
    expect(await hasMoved()).toBe(true);
  });

  it("moves when an admin shows the default texts again", async () => {
    await setChanged();
    await repository.setDefaultExplanationsAsActive({
      language_code: LANG,
      chapterIds: [chapterId],
    });
    expect(await hasMoved()).toBe(true);
  });
});
