import type Database from "database/src/models/Database";
import { type Kysely, sql } from "kysely";
import type { db } from "../../shared/shared.plugin";
import { refuseSecondOfAType } from "./prompt.repository";

export class UserPromptRepository {
  constructor(private readonly db: db) {}

  async getActivePromptByType(explanationType: string) {
    console.log(
      `[TEMPLATE] Getting active prompt for type: ${explanationType}`,
    );

    try {
      const prompt = await this.db
        .getOrCreateConnection()
        .selectFrom("user_prompt_templates")
        .where("explanation_type", "=", explanationType)
        .where("status", "=", "active")
        .select([
          "id",
          "template_name",
          "explanation_type",
          "prompt_template",
          "status",
        ])
        .executeTakeFirst();

      if (prompt) {
        console.log(
          `[TEMPLATE] Found active prompt for ${explanationType}: ${prompt.template_name}`,
        );
      } else {
        console.log(`[TEMPLATE] No active prompt found for ${explanationType}`);
      }

      return prompt;
    } catch (error) {
      console.error(
        `[TEMPLATE] Error querying prompt for ${explanationType}:`,
        error,
      );
      return null;
    }
  }

  async getAll() {
    return this.db
      .getOrCreateConnection()
      .selectFrom("user_prompt_templates")
      .selectAll()
      .execute();
  }

  async getAllActivePrompts() {
    console.log("[TEMPLATE] Getting all active prompts");

    try {
      const prompts = await this.db
        .getOrCreateConnection()
        .selectFrom("user_prompt_templates")
        .where("status", "=", "active")
        .select([
          "id",
          "template_name",
          "explanation_type",
          "prompt_template",
          "status",
        ])
        .execute();

      console.log(`[TEMPLATE] Found ${prompts.length} active prompts`);
      return prompts;
    } catch (error) {
      console.error("[TEMPLATE] Error querying all active prompts:", error);
      return [];
    }
  }

  async update(id: number, promptTemplate: string, startedFrom?: string) {
    const { numUpdatedRows } = await this.db
      .getOrCreateConnection()
      .updateTable("user_prompt_templates")
      .set({ prompt_template: promptTemplate, updated_at: new Date() })
      .where("id", "=", id)
      .$if(startedFrom !== undefined, (query) =>
        query.where("prompt_template", "in", [
          promptTemplate,
          startedFrom as string,
        ]),
      )
      .executeTakeFirst();
    return numUpdatedRows > 0;
  }

  async exists(id: number) {
    const prompt = await this.db
      .getOrCreateConnection()
      .selectFrom("user_prompt_templates")
      .where("id", "=", id)
      .select("id")
      .executeTakeFirst();
    return prompt !== undefined;
  }

  async createPromptTemplate(
    templateName: string,
    explanationType: string,
    promptTemplate: string,
    status: "active" | "inactive" = "active",
  ) {
    return this.db
      .getOrCreateConnection()
      .insertInto("user_prompt_templates")
      .values({
        template_name: templateName,
        explanation_type: explanationType,
        prompt_template: promptTemplate,
        status,
      })
      .returning([
        "id",
        "template_name",
        "explanation_type",
        "prompt_template",
        "status",
      ])
      .executeTakeFirstOrThrow()
      .catch(refuseSecondOfAType);
  }

  async delete(id: number) {
    return this.db
      .getOrCreateConnection()
      .deleteFrom("user_prompt_templates")
      .where("id", "=", id)
      .execute();
  }

  async setActive(
    id: number,
    connection: Pick<
      Kysely<Database>,
      "updateTable"
    > = this.db.getOrCreateConnection(),
  ) {
    const { numUpdatedRows } = await connection
      .updateTable("user_prompt_templates")
      .set({
        status: sql<string>`case when id = ${id} then 'active' else 'inactive' end`,
      })
      .where("explanation_type", "=", (eb) =>
        eb
          .selectFrom("user_prompt_templates as chosen")
          .where("chosen.id", "=", id)
          .select("chosen.explanation_type"),
      )
      .executeTakeFirst();
    return numUpdatedRows > 0;
  }

  async setStatus(id: number, status: "active" | "inactive") {
    return this.db
      .getOrCreateConnection()
      .updateTable("user_prompt_templates")
      .set({ status })
      .where("id", "=", id)
      .execute();
  }
}
