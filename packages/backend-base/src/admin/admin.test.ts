import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import PromptStatusEnum from "database/src/models/public/PromptStatusEnum";
import { Elysia } from "elysia";

import authPlugin from "../auth/auth.plugin";
import { oneChangeAtATime } from "../bible/repository/explanations-lock";
import { UserPromptRepository } from "../bible/repository/user-prompt.repository";
import { getAiProvider, resetAiProviderCache } from "../shared/ai";
import { BYLINE_SUMMARY_REQUIREMENT } from "../shared/byline-chunking";
import { getTestClient } from "../shared/test-client";
import { createTestUser } from "../shared/test-helpers";
import Backend from "./admin.plugin";
import { BatchOperationService } from "./services/batch-operations.service";

describe("Admin Plugin", () => {
  let adminUser: Awaited<ReturnType<typeof createTestUser>>;
  let regularUser: Awaited<ReturnType<typeof createTestUser>>;
  const plugin = new Elysia().use(Backend).use(authPlugin);
  // @ts-ignore - Combined plugin types
  const testClient = getTestClient<typeof plugin>(plugin);

  beforeAll(async () => {
    adminUser = await createTestUser({ isAdmin: true });
    regularUser = await createTestUser({ isAdmin: false });
  });

  afterAll(() => {
    Backend.store.db.closeConnection();
    Backend.store.cache.disconnect();
  });

  describe("Topics", () => {
    it("PUT /admin/topics/:id - an empty place in the order and an empty description are kept empty", async () => {
      const topics = testClient.admin.topics as any;
      const headers = { authorization: `Bearer ${adminUser.accessToken}` };
      const topic = {
        name: `Order ${crypto.randomUUID()}`,
        category: "THEME",
        description: "On order",
        sort_order: 4,
      };
      const created = await topics.post(topic, { headers });
      const { topic_id } = created.data.topic;

      const saved = await topics[topic_id].put(
        { ...topic, description: null, sort_order: null },
        { headers },
      );
      await topics[topic_id].delete(null, { headers });

      expect(saved.error).toBeFalsy();
      expect(saved.data.topic).toMatchObject({
        description: null,
        sort_order: null,
      });
    });

    it("POST /admin/topics/translate-all - does not say it worked when neither part started", async () => {
      const answer = {
        success: false,
        message: "0 of 2 parts started under batch 7.",
        results: [
          {
            success: false,
            name: "Topic names",
            error: "It could not be started.",
          },
        ],
        cancelled: false,
        parentBatchId: 7,
      };
      const translate = spyOn(
        BatchOperationService.prototype,
        "generateTopicCompleteTranslationBatch",
      ).mockResolvedValue(answer as never);

      const { data } = await (testClient.admin.topics as any)[
        "translate-all"
      ].post(
        { model: "gpt-6.1-terra", target_language_code: "pt-BR" },
        { headers: { authorization: `Bearer ${adminUser.accessToken}` } },
      );
      translate.mockRestore();

      expect(data).toEqual(answer);
    });

    it("POST /admin/topics/translate-explanations - asks for the languages, the types and the topic that were sent", async () => {
      const translate = spyOn(
        BatchOperationService.prototype,
        "generateTopicExplanationTranslationBatch",
      ).mockResolvedValue({ id: "one" } as never);
      const topics = testClient.admin.topics as any;

      const { data } = await topics["translate-explanations"].post(
        {
          model: "a-model",
          target_language_code: "es-MX",
          explanation_types: ["byline"],
          skip_existing: true,
          topic_id: "the-flood",
        },
        { headers: { authorization: `Bearer ${adminUser.accessToken}` } },
      );
      const [asked] = translate.mock.calls;
      translate.mockRestore();

      expect(data.batchId).toBe("one");
      expect(asked).toEqual([
        "a-model",
        adminUser.userId,
        "en-US",
        "es-MX",
        ["byline"],
        true,
        "medium",
        undefined,
        "the-flood",
      ]);
    });
  });

  describe("User Management", () => {
    it("GET /admin/users - admin can list all users", async () => {
      const { data, error } = await testClient.admin.users.get({
        headers: {
          authorization: `Bearer ${adminUser.accessToken}`,
        },
      });

      expect(error).toBeFalsy();
      expect(data).toBeTruthy();
      expect(Array.isArray(data)).toBe(true);

      if (!data) throw new Error("Data should not be null");
      expect(data.length).toBeGreaterThan(0);

      // Verify user structure
      const user = data[0];
      expect(user.id).toBeDefined();
      expect(user.email).toBeDefined();
      expect(user.firstName).toBeDefined();
      expect(user.lastName).toBeDefined();
      expect(user.is_admin).toBeDefined();
    });

    it("lists the newest first, and nobody moves when their access changes", async () => {
      const headers = { authorization: `Bearer ${adminUser.accessToken}` };
      const order = async () =>
        (await testClient.admin.users.get({ headers })).data?.map(
          ({ id }) => id,
        ) ?? [];
      const before = await order();

      // @ts-ignore - Dynamic path parameter
      await testClient.admin.user[adminUser.userId]["admin-status"].patch(
        { is_admin: true },
        { headers },
      );

      expect(await order()).toEqual(before);
      expect(before.indexOf(regularUser.userId)).toBeLessThan(
        before.indexOf(adminUser.userId),
      );
    });

    it("GET /admin/users - non-admin cannot list users", async () => {
      const { error, status } = await testClient.admin.users.get({
        headers: {
          authorization: `Bearer ${regularUser.accessToken}`,
        },
      });

      expect(error).toBeTruthy();
      expect(status).toBe(403);
    });

    it("PATCH /admin/user/:id/admin-status - admin can change user admin status", async () => {
      // @ts-ignore - Dynamic path parameter
      const { data, error } = await testClient.admin.user[regularUser.userId][
        "admin-status"
      ].patch(
        {
          is_admin: true,
        },
        {
          headers: {
            authorization: `Bearer ${adminUser.accessToken}`,
          },
        },
      );

      expect(error).toBeFalsy();
      expect(data).toBeTruthy();
      expect(data?.success).toBe(true);
      expect(data?.message).toContain(regularUser.userId);

      // Revert the change
      // @ts-ignore - Dynamic path parameter
      await testClient.admin.user[regularUser.userId]["admin-status"].patch(
        {
          is_admin: false,
        },
        {
          headers: {
            authorization: `Bearer ${adminUser.accessToken}`,
          },
        },
      );
    });

    it("PATCH /admin/user/:id/admin-status - non-admin cannot change admin status", async () => {
      // @ts-ignore - Dynamic path parameter
      const { error, status } = await testClient.admin.user[regularUser.userId][
        "admin-status"
      ].patch(
        {
          is_admin: true,
        },
        {
          headers: {
            authorization: `Bearer ${regularUser.accessToken}`,
          },
        },
      );

      expect(error).toBeTruthy();
      expect(status).toBe(403);
    });
  });

  describe("Explanation Languages", () => {
    it("GET /admin/explanations/languages - admin can get language list", async () => {
      const { data, error } = await testClient.admin.explanations.languages.get(
        {
          headers: {
            authorization: `Bearer ${adminUser.accessToken}`,
          },
        },
      );

      expect(error).toBeFalsy();
      expect(data).toBeTruthy();
      expect(Array.isArray(data)).toBe(true);
    });

    it("GET /admin/explanations/languages - non-admin cannot access", async () => {
      const { error, status } =
        await testClient.admin.explanations.languages.get({
          headers: {
            authorization: `Bearer ${regularUser.accessToken}`,
          },
        });

      expect(error).toBeTruthy();
      expect(status).toBe(403);
    });
  });

  describe("The explanation readers see", () => {
    const LANGUAGE = "zz-Sh";
    const { summary, byline } = ExplanationTypeEnum;
    const db = () => Backend.store.db.getOrCreateConnection();
    let chapters: number[];

    const write = (
      rows: {
        chapter: number;
        type?: ExplanationTypeEnum;
        version: number;
        active?: boolean;
        byDefault?: boolean;
      }[],
    ) =>
      db()
        .insertInto("explanations")
        .values(
          rows.map(({ chapter, type, version, active, byDefault }) => ({
            chapter_id: chapters[chapter - 1],
            type: type ?? summary,
            explanation: `version ${version}`,
            version,
            is_active: active ?? false,
            created_by_admin: byDefault ?? false,
            language_code: LANGUAGE,
          })),
        )
        .execute();

    const shown = async () => {
      const rows = await db()
        .selectFrom("explanations")
        .select(["chapter_id", "type", "version"])
        .where("language_code", "=", LANGUAGE)
        .where("is_active", "=", true)
        .execute();
      return rows
        .map(
          ({ chapter_id, type, version }) =>
            `${chapters.indexOf(chapter_id) + 1} ${type} ${version}`,
        )
        .sort();
    };

    const change = (what: string, more: object = {}) =>
      (testClient.admin.explanations as any)[what].post(
        {
          isBibleBatch: false,
          languageCode: LANGUAGE,
          bookName: "Ruth",
          chapter: "all",
          ...more,
        },
        { headers: { authorization: `Bearer ${adminUser.accessToken}` } },
      );

    const clear = () =>
      db()
        .deleteFrom("explanations")
        .where("language_code", "=", LANGUAGE)
        .execute();

    beforeAll(async () => {
      const rows = await db()
        .selectFrom("chapters")
        .innerJoin("books", "books.book_id", "chapters.book_id")
        .select("chapter_id")
        .where("books.name", "=", "Ruth")
        .orderBy("chapter_number")
        .execute();
      chapters = rows.map(({ chapter_id }) => chapter_id);
    });

    beforeEach(clear);
    afterAll(clear);

    it("is the one the playground compares with, whatever was written later", async () => {
      const version = "ZZ-SHOWN";
      await db()
        .insertInto("bible_versions")
        .values({
          version_key: version,
          version_name: version,
          language_code: LANGUAGE,
        })
        .execute();
      const compared = async (chapter: number) => {
        const { data } =
          await testClient.admin.prompts.explanation.existing.get({
            query: {
              book_name: "Ruth",
              chapter_number: String(chapter),
              bible_version: version,
              explanation_type: summary,
            },
            headers: { authorization: `Bearer ${adminUser.accessToken}` },
          });
        return data || null;
      };

      try {
        await write([
          { chapter: 1, version: 1 },
          { chapter: 1, version: 2, active: true },
          { chapter: 1, version: 3 },
          { chapter: 2, version: 1 },
        ]);

        expect(await compared(1)).toBe("version 2");
        expect(await compared(2)).toBeNull();
      } finally {
        await db()
          .deleteFrom("bible_versions")
          .where("version_key", "=", version)
          .execute();
      }
    });

    it("becomes the version chosen, in every chapter chosen", async () => {
      await write([
        { chapter: 1, version: 1, active: true },
        { chapter: 1, version: 2 },
        { chapter: 1, type: byline, version: 1 },
        { chapter: 2, version: 2 },
        { chapter: 2, version: 3, active: true },
      ]);

      const { data } = await change("set-specific-version-active", {
        version: 2,
      });

      expect(data.updatedCount).toBe(2);
      expect(await shown()).toEqual(["1 summary 2", "2 summary 2"]);
    });

    it("stays as it was everywhere when one would have no such version", async () => {
      await write([
        { chapter: 1, version: 1, active: true },
        { chapter: 1, version: 2 },
        { chapter: 1, type: byline, version: 1, active: true },
        { chapter: 2, version: 1, active: true },
        { chapter: 2, version: 2 },
      ]);

      const { status } = await change("set-specific-version-active", {
        version: 2,
      });

      expect(status).toBe(409);
      expect(await shown()).toEqual([
        "1 byline 1",
        "1 summary 1",
        "2 summary 1",
      ]);
    });

    it("stays shown when someone is deleting the version chosen at that moment", async () => {
      await write([
        { chapter: 1, version: 1, active: true },
        { chapter: 1, version: 2 },
      ]);

      const choosing = await db()
        .transaction()
        .execute(async (trx) => {
          await oneChangeAtATime(trx, LANGUAGE);
          await trx
            .deleteFrom("explanations")
            .where("language_code", "=", LANGUAGE)
            .where("version", "=", 2)
            .execute();
          const answer = change("set-specific-version-active", { version: 2 });
          await Bun.sleep(150);
          return { answer };
        });

      expect((await choosing.answer).status).toBe(409);
      expect(await shown()).toEqual(["1 summary 1"]);
    });

    it("is not deleted while someone is choosing what is shown", async () => {
      await write([
        { chapter: 1, version: 1, active: true },
        { chapter: 1, version: 2 },
      ]);
      const deleting = await db()
        .transaction()
        .execute(async (trx) => {
          await oneChangeAtATime(trx, LANGUAGE);
          const answer = testClient.admin.explanations.inactive.delete(
            { isBibleBatch: true, languageCode: LANGUAGE },
            { headers: { authorization: `Bearer ${adminUser.accessToken}` } },
          );
          const first = await Promise.race([
            answer.then(() => "deleted"),
            Bun.sleep(150).then(() => "waiting"),
          ]);
          return { answer, first };
        });

      expect(deleting.first).toBe("waiting");
      expect((await deleting.answer).data?.deletedCount).toBe(1);
      expect(await shown()).toEqual(["1 summary 1"]);
    });

    it("is made the default, and a default with nothing shown beside it stays", async () => {
      await write([
        { chapter: 1, version: 1, byDefault: true },
        { chapter: 1, version: 2, active: true },
        { chapter: 2, version: 1, byDefault: true },
      ]);

      const { data } = await change("set-active-as-default");

      expect(data.promotedCount).toBe(1);
      const defaults = await db()
        .selectFrom("explanations")
        .select(["chapter_id", "version"])
        .where("language_code", "=", LANGUAGE)
        .where("created_by_admin", "=", true)
        .orderBy("chapter_id")
        .execute();
      expect(
        defaults.map((one) => [
          chapters.indexOf(one.chapter_id) + 1,
          one.version,
        ]),
      ).toEqual([
        [1, 2],
        [2, 1],
      ]);
    });

    it("becomes the default, and stays where there is no default", async () => {
      await write([
        { chapter: 1, version: 1, byDefault: true },
        { chapter: 1, version: 2, active: true },
        { chapter: 1, type: byline, version: 2, active: true },
        { chapter: 2, version: 2, active: true },
      ]);

      const { data } = await change("set-defaults-active");

      expect(data.activatedCount).toBe(1);
      expect(await shown()).toEqual([
        "1 byline 2",
        "1 summary 1",
        "2 summary 2",
      ]);
    });
  });

  describe("Prompts", () => {
    const OTHER = "zz-other";
    const db = () => Backend.store.db.getOrCreateConnection();
    const prompts = () => testClient.admin.prompts as any;
    const headers = () => ({
      authorization: `Bearer ${adminUser.accessToken}`,
    });
    let system: { prompt_id: number; status: PromptStatusEnum };
    let seeded = false;

    const statusOf = async (type: string) =>
      (
        await db()
          .selectFrom("prompts")
          .select("status")
          .where("prompt_type", "=", type)
          .executeTakeFirstOrThrow()
      ).status;

    const setStatus = (type: string, status: PromptStatusEnum) =>
      db()
        .updateTable("prompts")
        .set({ status })
        .where("prompt_type", "=", type)
        .execute();

    const written = (prompt_type: string) =>
      db()
        .insertInto("prompts")
        .values({
          prompt: "Explain it.",
          status: PromptStatusEnum.active,
          prompt_type,
        })
        .returning(["prompt_id", "status"])
        .executeTakeFirstOrThrow();

    beforeAll(async () => {
      const known = await db()
        .selectFrom("prompts")
        .select(["prompt_id", "status"])
        .where("prompt_type", "=", "system")
        .executeTakeFirst();
      seeded = !known;
      system = known ?? (await written("system"));
      await written(OTHER);
    });

    afterAll(async () => {
      if (!seeded) await setStatus("system", system.status);
      await db()
        .deleteFrom("prompts")
        .where("prompt_type", "in", seeded ? [OTHER, "system"] : [OTHER])
        .execute();
    });

    it("sets one as active without switching off the ones of other types", async () => {
      await setStatus("system", PromptStatusEnum.inactive);

      const { error } = await prompts()
        .system({ id: String(system.prompt_id) })
        .status.put({ status: "active" }, { headers: headers() });

      expect(error).toBeFalsy();
      expect(await statusOf("system")).toBe(PromptStatusEnum.active);
      expect(await statusOf(OTHER)).toBe(PromptStatusEnum.active);
    });

    it("saves nothing, and says so, when the one to change is not there", async () => {
      const { status } = await prompts()
        .system({ id: "2147483647" })
        .put({ prompt: "Explain it better." }, { headers: headers() });

      expect(status).toBe(404);
    });

    it("saves nothing, and says so, when the template to change is not there", async () => {
      const { status } = await prompts()
        .user({ id: "2147483647" })
        .put({ prompt_template: "Sum it up." }, { headers: headers() });

      expect(status).toBe(404);
    });

    it("does not write over what someone else saved in the meantime", async () => {
      const { prompt_id } = await db()
        .selectFrom("prompts")
        .select("prompt_id")
        .where("prompt_type", "=", OTHER)
        .executeTakeFirstOrThrow();
      const save = (prompt: string, started_from: string) =>
        prompts()
          .system({ id: String(prompt_id) })
          .put({ prompt, started_from }, { headers: headers() });

      const first = await save("Explain it well.", "Explain it.");
      const again = await save("Explain it well.", "Explain it.");
      const late = await save("Explain it badly.", "Explain it.");

      expect([first.status, again.status, late.status]).toEqual([
        200, 200, 409,
      ]);
      const { prompt } = await db()
        .selectFrom("prompts")
        .select("prompt")
        .where("prompt_id", "=", prompt_id)
        .executeTakeFirstOrThrow();
      expect(prompt).toBe("Explain it well.");
    });

    it("answers with the system prompt it created", async () => {
      const type = (prompt_type: string) =>
        db()
          .updateTable("prompts")
          .set({ prompt_type })
          .where("prompt_id", "=", system.prompt_id)
          .execute();
      await type("zz-put-away");

      const { data, status } = await prompts().system.post(
        { prompt: "Explain it again." },
        { headers: headers() },
      );
      await db()
        .deleteFrom("prompts")
        .where("prompt_type", "=", "system")
        .execute();
      await type("system");

      expect(status).toBe(200);
      expect(data).toEqual({
        prompt_id: expect.any(Number),
        prompt: "Explain it again.",
        status: "inactive",
        prompt_type: "system",
      });
    });

    it("takes a template of every type a batch of topics asks for", async () => {
      const answers: number[] = [];
      for (const type of ["summary", "byline", "detailed"]) {
        const { status } = await prompts().user.post(
          {
            template_name: "zz-batch",
            explanation_type: `topic-${type}`,
            prompt_template: "Explain it.",
          },
          { headers: headers() },
        );
        answers.push(status);
      }
      await db()
        .deleteFrom("user_prompt_templates")
        .where("template_name", "=", "zz-batch")
        .execute();

      expect(answers).not.toContain(422);
    });

    it("restores all the defaults, or none", async () => {
      await setStatus("system", PromptStatusEnum.inactive);
      const missing = spyOn(
        UserPromptRepository.prototype,
        "setActive",
      ).mockResolvedValue(false);

      const { status } = await prompts()["restore-defaults"].post(null, {
        headers: headers(),
      });
      missing.mockRestore();

      expect(status).toBe(404);
      expect(await statusOf("system")).toBe(PromptStatusEnum.inactive);
      await setStatus("system", PromptStatusEnum.active);
    });

    it("switches nothing off when the one to set as active is not there", async () => {
      const { status } = await prompts()
        .system({ id: "2147483647" })
        .status.put({ status: "active" }, { headers: headers() });

      expect(status).toBe(404);
      expect(await statusOf("system")).toBe(PromptStatusEnum.active);
      expect(await statusOf(OTHER)).toBe(PromptStatusEnum.active);
    });

    it("restores the default system prompt, whatever its id, and leaves the others on", async () => {
      await setStatus("system", PromptStatusEnum.inactive);

      const { error } = await prompts()["restore-defaults"].post(null, {
        headers: headers(),
      });

      expect(error).toBeFalsy();
      expect(await statusOf("system")).toBe(PromptStatusEnum.active);
      expect(await statusOf(OTHER)).toBe(PromptStatusEnum.active);
    });

    it("says that there is already one of a type instead of answering as if it was created", async () => {
      const another = await prompts().system.post(
        { prompt: "Explain it again." },
        { headers: headers() },
      );
      const template = await prompts().user.post(
        {
          template_name: "summary_template",
          explanation_type: "summary",
          prompt_template: "Sum it up.",
        },
        { headers: headers() },
      );

      expect([another.status, template.status]).toEqual([409, 409]);
    });

    it("creates the prompt of a topic type that has none", async () => {
      const { data, status } = await prompts().user.post(
        {
          template_name: "Discovery",
          explanation_type: "topic-discovery",
          prompt_template: "Find the topics.",
        },
        { headers: headers() },
      );
      const { data: kept } = await prompts().user.get({ headers: headers() });
      await prompts()
        .user({ id: String(data.id) })
        .delete(null, { headers: headers() });

      expect(status).toBe(200);
      expect(
        kept.find(({ id }: { id: number }) => id === data.id),
      ).toMatchObject({
        explanation_type: "topic-discovery",
        status: "inactive",
      });
    });

    it("tells which ones are the defaults, that nobody can change", async () => {
      const { data } = await prompts().user.get({ headers: headers() });

      expect(
        data
          .filter((template: { is_default: boolean }) => template.is_default)
          .map(
            (template: { explanation_type: string }) =>
              template.explanation_type,
          )
          .sort(),
      ).toEqual(["byline", "detailed", "summary"]);
    });
  });

  describe("Auto-Highlights Administration", () => {
    let testThemeId: number;

    it("GET /admin/highlight-themes/all - admin can get all themes", async () => {
      const { data, error } = await testClient.admin[
        "highlight-themes"
      ].all.get({
        headers: {
          authorization: `Bearer ${adminUser.accessToken}`,
        },
      });

      expect(error).toBeFalsy();
      expect(data?.success).toBe(true);
      const themes = data?.data ?? [];
      expect(themes.length).toBeGreaterThanOrEqual(6);
      expect(themes[0]).toHaveProperty("theme_id");
      expect(themes[0]).toHaveProperty("name");
      expect(themes[0]).toHaveProperty("color");
      expect(themes[0]).toHaveProperty("is_active");
      testThemeId = themes[0].theme_id;
    });

    it("GET /admin/highlight-themes/all - non-admin cannot access", async () => {
      const { error, status } = await testClient.admin[
        "highlight-themes"
      ].all.get({
        headers: {
          authorization: `Bearer ${regularUser.accessToken}`,
        },
      });

      expect(error).toBeTruthy();
      expect(status).toBe(403);
    });

    it("PATCH /admin/highlight-themes/:theme_id - admin can toggle theme status", async () => {
      // @ts-ignore - Dynamic path parameter
      const { data, error } = await testClient.admin["highlight-themes"][
        testThemeId
      ].patch(
        {
          is_active: false,
        },
        {
          headers: {
            authorization: `Bearer ${adminUser.accessToken}`,
          },
        },
      );

      expect(error).toBeFalsy();
      expect(data).toBeTruthy();
      expect(data?.success).toBe(true);

      // Verify the change
      const { data: themes } = await testClient.admin[
        "highlight-themes"
      ].all.get({
        headers: {
          authorization: `Bearer ${adminUser.accessToken}`,
        },
      });

      const updated = themes?.data?.find(
        (t: any) => t.theme_id === testThemeId,
      );
      expect(updated?.is_active).toBe(false);

      // Revert
      // @ts-ignore - Dynamic path parameter
      await testClient.admin["highlight-themes"][testThemeId].patch(
        {
          is_active: true,
        },
        {
          headers: {
            authorization: `Bearer ${adminUser.accessToken}`,
          },
        },
      );
    });

    it("PATCH /admin/highlight-themes/:theme_id - non-admin cannot toggle", async () => {
      // @ts-ignore - Dynamic path parameter
      const { error, status } = await testClient.admin["highlight-themes"][
        testThemeId
      ].patch(
        {
          is_active: false,
        },
        {
          headers: {
            authorization: `Bearer ${regularUser.accessToken}`,
          },
        },
      );

      expect(error).toBeTruthy();
      expect(status).toBe(403);
    });

    it("GET /admin/auto-highlight-settings/default-relevance - admin can get default relevance", async () => {
      const { data, error } = await testClient.admin["auto-highlight-settings"][
        "default-relevance"
      ].get({
        headers: {
          authorization: `Bearer ${adminUser.accessToken}`,
        },
      });

      expect(error).toBeFalsy();
      expect(data).toBeTruthy();
      expect(data?.success).toBe(true);
      expect(data?.data?.default_relevance).toBeDefined();
      expect(typeof data?.data?.default_relevance).toBe("number");
      expect(data?.data?.default_relevance).toBeGreaterThanOrEqual(1);
      expect(data?.data?.default_relevance).toBeLessThanOrEqual(5);
    });

    it("PATCH /admin/auto-highlight-settings/default-relevance - admin can update default relevance", async () => {
      const { data, error } = await testClient.admin["auto-highlight-settings"][
        "default-relevance"
      ].patch(
        {
          default_relevance: 4,
        },
        {
          headers: {
            authorization: `Bearer ${adminUser.accessToken}`,
          },
        },
      );

      expect(error).toBeFalsy();
      expect(data).toBeTruthy();
      expect(data?.success).toBe(true);

      // Verify the change
      const { data: settings } = await testClient.admin[
        "auto-highlight-settings"
      ]["default-relevance"].get({
        headers: {
          authorization: `Bearer ${adminUser.accessToken}`,
        },
      });

      expect(settings?.data?.default_relevance).toBe(4);

      // Reset to default
      await testClient.admin["auto-highlight-settings"][
        "default-relevance"
      ].patch(
        {
          default_relevance: 3,
        },
        {
          headers: {
            authorization: `Bearer ${adminUser.accessToken}`,
          },
        },
      );
    });

    it("PATCH /admin/auto-highlight-settings/default-relevance - non-admin cannot update", async () => {
      const { error, status } = await testClient.admin[
        "auto-highlight-settings"
      ]["default-relevance"].patch(
        {
          default_relevance: 2,
        },
        {
          headers: {
            authorization: `Bearer ${regularUser.accessToken}`,
          },
        },
      );

      expect(error).toBeTruthy();
      expect(status).toBe(403);
    });

    it("POST /admin/batch-auto-highlights - admin can create batch", async () => {
      const db = Backend.store.db.getOrCreateConnection();
      const existingPrompt = await db
        .selectFrom("prompts")
        .select(["prompt_id", "status"])
        .where("prompt_type", "=", "auto-highlight")
        .executeTakeFirst();
      const seededPrompt = existingPrompt
        ? undefined
        : await db
            .insertInto("prompts")
            .values({
              prompt: "Highlight the themes of {book_name}.",
              status: PromptStatusEnum.active,
              prompt_type: "auto-highlight",
            })
            .returning("prompt_id")
            .executeTakeFirstOrThrow();
      if (existingPrompt)
        await db
          .updateTable("prompts")
          .set({ status: PromptStatusEnum.active })
          .where("prompt_id", "=", existingPrompt.prompt_id)
          .execute();
      const enqueue = spyOn(
        Backend.store.batchMonitoringQueue,
        "add",
      ).mockResolvedValue({} as any);
      const aiProvider = process.env.AI_PROVIDER;
      process.env.AI_PROVIDER = "stub";
      resetAiProviderCache();
      let batchId: string | undefined;

      try {
        const { data, error } = await testClient.admin[
          "batch-auto-highlights"
        ].post(
          {
            type: "book",
            model: "gpt-4o-mini",
            effort: "low",
            bookName: "Philemon",
          },
          {
            headers: {
              authorization: `Bearer ${adminUser.accessToken}`,
            },
          },
        );

        expect(error).toBeFalsy();
        expect(data?.success).toBe(true);
        batchId = data?.data?.id;
        expect(batchId).toBeTruthy();

        const job = await db
          .selectFrom("batch_jobs")
          .innerJoin("books", "books.book_id", "batch_jobs.book_id")
          .select(["batch_jobs.batch_type", "books.name", "batch_jobs.status"])
          .where("batch_jobs.openai_batch_id", "=", batchId ?? "")
          .where("batch_jobs.created_by", "=", adminUser.userId)
          .executeTakeFirst();
        expect(job).toEqual({
          batch_type: "auto-highlight",
          name: "Philemon",
          status: "validating",
        });
        expect(enqueue).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ batchId }),
          expect.objectContaining({ jobId: batchId }),
        );
      } finally {
        enqueue.mockRestore();
        await db
          .deleteFrom("batch_jobs")
          .where("created_by", "=", adminUser.userId)
          .where("batch_type", "=", "auto-highlight")
          .execute();
        if (seededPrompt)
          await db
            .deleteFrom("prompts")
            .where("prompt_id", "=", seededPrompt.prompt_id)
            .execute();
        if (existingPrompt)
          await db
            .updateTable("prompts")
            .set({ status: existingPrompt.status })
            .where("prompt_id", "=", existingPrompt.prompt_id)
            .execute();
        if (aiProvider === undefined)
          Reflect.deleteProperty(process.env, "AI_PROVIDER");
        else process.env.AI_PROVIDER = aiProvider;
        resetAiProviderCache();
      }
    });

    it("POST /admin/batch-auto-highlights - non-admin cannot create batch", async () => {
      const { error, status } = await testClient.admin[
        "batch-auto-highlights"
      ].post(
        {
          type: "book",
          model: "gpt-4o-mini",
          effort: "low",
          bookName: "Philemon",
        },
        {
          headers: {
            authorization: `Bearer ${regularUser.accessToken}`,
          },
        },
      );

      expect(error).toBeTruthy();
      expect(status).toBe(403);
    });
  });

  describe("Playground", () => {
    it("fills the language in both prompts, as the batches do, and leaves a text to translate as it is", async () => {
      const aiProvider = process.env.AI_PROVIDER;
      process.env.AI_PROVIDER = "stub";
      resetAiProviderCache();
      const asked = spyOn(getAiProvider(), "responsesCreate");
      const run = (prompt_type: string, more = {}) =>
        testClient.admin.prompts.playground.post(
          {
            system_prompt: "Always write in {language}. {localized_title}",
            user_prompt: "{bookName} {chapterNumber}, in {language}",
            prompt_type,
            book_name: "Ruth",
            chapter_number: 2,
            bible_version: "NASB1995",
            model: "gpt-6-luna",
            effort: "low",
            send_chapter_context: false,
            ...more,
          },
          { headers: { authorization: `Bearer ${adminUser.accessToken}` } },
        );

      try {
        await run("summary");
        await run("translate", {
          target_language_code: "pt",
          explanation_type: "byline",
        });
        await run("byline");

        const [[summary], [translation], [byline]] = asked.mock.calls;
        expect(summary.instructions).toMatch(/^Always write in .*English\./);
        expect(summary.input).toMatch(/^Ruth 2, in .*English\r\n/);
        expect(translation.instructions).toMatch(
          /^Always write in Portuguese\. # .+ Ruth 2$/,
        );
        expect(translation.input).toBe(
          "{bookName} {chapterNumber}, in {language}",
        );
        expect(byline.input).toContain(BYLINE_SUMMARY_REQUIREMENT);
      } finally {
        asked.mockRestore();
        if (aiProvider === undefined)
          Reflect.deleteProperty(process.env, "AI_PROVIDER");
        else process.env.AI_PROVIDER = aiProvider;
        resetAiProviderCache();
      }
    });
  });

  describe("Retired OpenAI models", () => {
    it("an admin request naming a retired model reaches the service as its replacement, so a page loaded before the switch still works", async () => {
      const aiProvider = process.env.AI_PROVIDER;
      process.env.AI_PROVIDER = "stub";
      resetAiProviderCache();
      try {
        const { data, error } = await testClient.admin.prompts.playground.post(
          {
            system_prompt: "",
            user_prompt: "Explain {bookName} {chapterNumber}",
            prompt_type: "summary",
            book_name: "Genesis",
            chapter_number: 1,
            bible_version: "NASB1995",
            model: "gpt-5-nano",
            effort: "low",
            send_chapter_context: false,
          },
          { headers: { authorization: `Bearer ${adminUser.accessToken}` } },
        );

        expect(error).toBeFalsy();
        expect(data?.result).toStartWith("[stub-responses:gpt-6-luna]");
      } finally {
        if (aiProvider === undefined)
          Reflect.deleteProperty(process.env, "AI_PROVIDER");
        else process.env.AI_PROVIDER = aiProvider;
        resetAiProviderCache();
      }
    });
  });

  describe("User preferences", () => {
    const storedLanguage = async (userId: string) =>
      (
        await Backend.store.db
          .getOrCreateConnection()
          .selectFrom("user")
          .where("id", "=", userId)
          .select("preferred_language")
          .executeTakeFirstOrThrow()
      ).preferred_language;

    it("PATCH /user/preferences stores a well-formed language code", async () => {
      const { error, status } = await testClient.user.preferences.patch(
        { preferred_language: "pt-BR" },
        { headers: { authorization: `Bearer ${regularUser.accessToken}` } },
      );

      expect(error).toBeFalsy();
      expect(status).toBe(200);
      expect(await storedLanguage(regularUser.userId)).toBe("pt-BR");
    });

    it.each(["pt-BR'", "en OR 1", "", "x"])(
      "PATCH /user/preferences refuses %p with 400 and keeps the stored code",
      async (code) => {
        const { status } = await testClient.user.preferences.patch(
          { preferred_language: code },
          { headers: { authorization: `Bearer ${regularUser.accessToken}` } },
        );

        expect(status).toBe(400);
        expect(await storedLanguage(regularUser.userId)).toBe("pt-BR");
      },
    );
  });
});
