import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { db } from "database";
import type { PromptRepository } from "../bible/repository/prompt.repository";
import type { AiProvider } from "../shared/ai";
import { TopicService } from "./services/topic.service";

const CATEGORY = "SORT-TEST";

describe("sorting the topics of a category", () => {
  afterEach(async () => {
    await db
      .getOrCreateConnection()
      .deleteFrom("topics")
      .where("category", "=", CATEGORY)
      .execute();
  });

  it("counts the topics it moved, not the lines of the answer", async () => {
    const connection = db.getOrCreateConnection();
    for (const name of ["Flood", "Creation", "Exile"])
      await connection
        .insertInto("topics")
        .values({
          name,
          category: CATEGORY,
          slug: `sort-test-${name}`,
          sort_order: 9,
        })
        .execute();
    const service = new TopicService(db);
    const inside = service as unknown as {
      _ai: AiProvider;
      promptRepository: PromptRepository;
    };
    inside._ai = {
      responsesCreate: async () => ({
        outputText:
          "Here they are, in order:\n1. Creation\n2. The Flood\n3. Exile\n4. Creation",
      }),
    } as unknown as AiProvider;
    spyOn(inside.promptRepository, "getActivePromptByType").mockResolvedValue({
      prompt: "Sort {topics_list}",
    } as any);

    const answer = await service.sortTopicsChronologicallyByCategory(CATEGORY);

    expect(answer).toMatchObject({ sortedCount: 2, total: 3 });
    const saved = await connection
      .selectFrom("topics")
      .where("category", "=", CATEGORY)
      .select(["name", "sort_order"])
      .orderBy("name")
      .execute();
    expect(saved).toEqual([
      { name: "Creation", sort_order: 1 },
      { name: "Exile", sort_order: 2 },
      { name: "Flood", sort_order: 9 },
    ]);
  });
});
