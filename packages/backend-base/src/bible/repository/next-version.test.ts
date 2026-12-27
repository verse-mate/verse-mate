import { afterEach, describe, expect, it } from "bun:test";
import { db } from "database";
import ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import { writeNextVersion } from "./next-version";

const LANGUAGE = "zz-NV";
const connection = () => db.getOrCreateConnection();

const write = async (explanation: string, options?: object) => {
  const { chapter_id } = await connection()
    .selectFrom("chapters")
    .select("chapter_id")
    .orderBy("chapter_id")
    .executeTakeFirstOrThrow();
  return connection()
    .transaction()
    .execute((trx) =>
      writeNextVersion(
        trx,
        {
          chapter_id,
          type: ExplanationTypeEnum.summary,
          language_code: LANGUAGE,
          explanation,
        },
        options,
      ),
    );
};

const rows = () =>
  connection()
    .selectFrom("explanations")
    .where("language_code", "=", LANGUAGE)
    .select([
      "explanation_id",
      "version",
      "is_active",
      "explanation",
      "parent_explanation_id",
    ])
    .orderBy("version")
    .execute();

describe("writing the next version of a text", () => {
  afterEach(async () => {
    await connection()
      .deleteFrom("explanations")
      .where("language_code", "=", LANGUAGE)
      .execute();
  });

  it("gives a number to each of two written at the same time, and leaves one active", async () => {
    await Promise.all([write("one"), write("another"), write("a third")]);

    const saved = await rows();
    expect(saved.map(({ version }) => version)).toEqual([1, 2, 3]);
    expect(saved.map(({ is_active }) => is_active)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("says which text it was made from, when it was made from one", async () => {
    const first = await write("the text");
    await write("the text, rephrased", { madeFromLatest: true });
    await write("a new text");

    expect(
      (await rows()).map(({ parent_explanation_id }) => parent_explanation_id),
    ).toEqual([null, first.explanation_id, null]);
  });
});
