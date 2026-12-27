import type Database from "database/src/models/Database";
import type { NewExplanations } from "database/src/models/public/Explanations";
import type { Transaction } from "kysely";
import { oneChangeAtATime } from "./explanations-lock";

type Text = Pick<
  NewExplanations,
  "chapter_id" | "type" | "language_code" | "explanation"
>;

export async function writeNextVersion(
  trx: Transaction<Database>,
  { chapter_id, type, language_code, explanation }: Text,
  { madeFromLatest = false } = {},
) {
  await oneChangeAtATime(trx, language_code);

  const latest = await trx
    .selectFrom("explanations")
    .select(["explanation_id", "version"])
    .where("chapter_id", "=", chapter_id)
    .where("type", "=", type)
    .where("language_code", "=", language_code)
    .orderBy("version", "desc")
    .executeTakeFirst();

  await trx
    .updateTable("explanations")
    .set({ is_active: false })
    .where("chapter_id", "=", chapter_id)
    .where("type", "=", type)
    .where("language_code", "=", language_code)
    .execute();

  return trx
    .insertInto("explanations")
    .values({
      chapter_id,
      type,
      language_code,
      explanation,
      version: (latest?.version ?? 0) + 1,
      is_active: true,
      parent_explanation_id: madeFromLatest ? latest?.explanation_id : null,
      created_at: new Date(),
    })
    .returning(["explanation_id", "version"])
    .executeTakeFirstOrThrow();
}
