import type Database from "database/src/models/Database";
import PromptStatusEnum from "database/src/models/public/PromptStatusEnum";
import { type Kysely, sql } from "kysely";
import { ConflictError } from "../../common/errors";
import type { db } from "../../shared/shared.plugin";

const UNIQUE_VIOLATION = "23505";

export function refuseSecondOfAType(error: unknown): never {
  if ((error as { code?: string }).code !== UNIQUE_VIOLATION) throw error;
  throw new ConflictError("There is already a prompt of this type");
}

export class PromptRepository {
  constructor(private readonly db: db) {}

  async getActivePrompt(): Promise<{
    prompt_id: number;
    status: PromptStatusEnum;
    prompt: string;
    prompt_type: string;
  }> {
    const prompt = await this.db
      .getOrCreateConnection()
      .selectFrom("prompts")
      .select([
        "prompts.prompt_id",
        "prompts.prompt",
        "prompts.status",
        "prompts.prompt_type",
      ])
      .where("prompts.status", "=", PromptStatusEnum.active)
      .where("prompts.prompt_type", "=", "system")
      .executeTakeFirst();

    if (!prompt) {
      throw new ConflictError("Active System Prompt not found");
    }

    return {
      prompt_id: prompt.prompt_id,
      status: prompt.status,
      prompt: prompt.prompt,
      prompt_type: prompt.prompt_type,
    };
  }

  async getActivePromptByType(type: string): Promise<{
    prompt_id: number;
    status: PromptStatusEnum;
    prompt: string;
    prompt_type: string;
  }> {
    const prompt = await this.db
      .getOrCreateConnection()
      .selectFrom("prompts")
      .select([
        "prompts.prompt_id",
        "prompts.prompt",
        "prompts.status",
        "prompts.prompt_type",
      ])
      .where("prompts.status", "=", PromptStatusEnum.active)
      .where("prompts.prompt_type", "=", type)
      .executeTakeFirst();

    if (!prompt) {
      throw new ConflictError(`Active prompt of type '${type}' not found`);
    }

    return {
      prompt_id: prompt.prompt_id,
      status: prompt.status,
      prompt: prompt.prompt,
      prompt_type: prompt.prompt_type,
    };
  }

  async getUserPromptByType(type: string) {
    return this.db
      .getOrCreateConnection()
      .selectFrom("user_prompt_templates")
      .where("explanation_type", "=", type)
      .where("status", "=", "active")
      .selectAll()
      .executeTakeFirst();
  }

  async getAll() {
    return this.db
      .getOrCreateConnection()
      .selectFrom("prompts")
      .select([
        "prompts.prompt_id",
        "prompts.prompt",
        "prompts.status",
        "prompts.prompt_type",
      ])
      .execute();
  }

  async getFirstIdOfType(type: string) {
    const prompt = await this.db
      .getOrCreateConnection()
      .selectFrom("prompts")
      .where("prompt_type", "=", type)
      .select("prompt_id")
      .orderBy("prompt_id")
      .executeTakeFirst();
    return prompt?.prompt_id;
  }

  async setActive(
    id: number,
    connection: Pick<
      Kysely<Database>,
      "updateTable"
    > = this.db.getOrCreateConnection(),
  ) {
    const { numUpdatedRows } = await connection
      .updateTable("prompts")
      .set({
        status: sql<PromptStatusEnum>`(case when prompt_id = ${id} then 'active' else 'inactive' end)::prompt_status_enum`,
      })
      .where("prompt_type", "=", (eb) =>
        eb
          .selectFrom("prompts as chosen")
          .where("chosen.prompt_id", "=", id)
          .select("chosen.prompt_type"),
      )
      .executeTakeFirst();
    return numUpdatedRows > 0;
  }

  async create(
    prompt: string,
    status: PromptStatusEnum = PromptStatusEnum.active,
  ) {
    return this.db
      .getOrCreateConnection()
      .insertInto("prompts")
      .values({
        prompt,
        status,
      })
      .returning(["prompt_id", "prompt", "status", "prompt_type"])
      .executeTakeFirstOrThrow()
      .catch(refuseSecondOfAType);
  }

  async update(id: number, prompt: string, startedFrom?: string) {
    const { numUpdatedRows } = await this.db
      .getOrCreateConnection()
      .updateTable("prompts")
      .set({ prompt })
      .where("prompt_id", "=", id)
      .$if(startedFrom !== undefined, (query) =>
        query.where("prompt", "in", [prompt, startedFrom as string]),
      )
      .executeTakeFirst();
    return numUpdatedRows > 0;
  }

  async exists(id: number) {
    const prompt = await this.db
      .getOrCreateConnection()
      .selectFrom("prompts")
      .where("prompt_id", "=", id)
      .select("prompt_id")
      .executeTakeFirst();
    return prompt !== undefined;
  }

  async delete(id: number) {
    return this.db
      .getOrCreateConnection()
      .deleteFrom("prompts")
      .where("prompt_id", "=", id)
      .execute();
  }

  async setStatus(id: number, status: PromptStatusEnum) {
    return this.db
      .getOrCreateConnection()
      .updateTable("prompts")
      .set({ status })
      .where("prompt_id", "=", id)
      .execute();
  }
}
