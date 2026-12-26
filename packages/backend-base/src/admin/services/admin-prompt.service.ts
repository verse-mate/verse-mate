import type ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import PromptStatusEnum from "database/src/models/public/PromptStatusEnum";
import { PromptRepository } from "../../bible/repository/prompt.repository";
import { UserPromptRepository } from "../../bible/repository/user-prompt.repository";
import { ForbiddenError, NotFoundError } from "../../common/errors";
import { type AiProvider, getAiProvider } from "../../shared/ai";
import {
  generateChunkedBylineParallel,
  shouldUseBylineChunking,
  toBylineVerses,
} from "../../shared/byline-chunking";
import type { db } from "../../shared/shared.plugin";

const PROTECTED_PROMPT_IDS = [1, 2, 3];

const isDefault = (id: number) => PROTECTED_PROMPT_IDS.includes(id);

interface PlaygroundRequest {
  system_prompt: string;
  user_prompt: string;
  prompt_type: string;
  book_name: string;
  chapter_number: number;
  bible_version: string;
  model: string;
  effort: "low" | "medium" | "high";
  send_chapter_context: boolean;
  max_output_tokens?: number;
}

export class AdminPromptService {
  private promptRepository: PromptRepository;
  private userPromptRepository: UserPromptRepository;
  private ai: AiProvider;

  constructor(private readonly db: db) {
    this.promptRepository = new PromptRepository(this.db);
    this.userPromptRepository = new UserPromptRepository(this.db);
    // Per spec feat-integrations br-int-001 (D-001): consume AI through abstraction.
    this.ai = getAiProvider();
  }

  // --- System Prompt Methods ---

  async getAllSystemPrompts() {
    const prompts = await this.promptRepository.getAll();
    return prompts.map((prompt) => ({
      ...prompt,
      is_default: isDefault(prompt.prompt_id),
    }));
  }

  async createSystemPrompt(prompt: string) {
    // Creates an inactive prompt. Use setSystemPromptStatus to activate.
    return this.promptRepository.create(prompt, PromptStatusEnum.inactive);
  }

  async setSystemPromptStatus(id: number, status: PromptStatusEnum) {
    if (status === PromptStatusEnum.active) {
      const type = await this.promptRepository.getTypeById(id);
      if (!type) throw new NotFoundError(`Prompt ${id} not found`);
      await this.promptRepository.setInactiveByType(type);
    }
    await this.promptRepository.setStatus(id, status);
    return {
      success: true,
      message: `System prompt ${id} status set to ${status}`,
    };
  }

  async updateSystemPrompt(id: number, prompt: string) {
    if (isDefault(id)) {
      throw new ForbiddenError("This is a default prompt and cannot be edited");
    }
    const { numUpdatedRows } = await this.promptRepository.update(id, prompt);
    if (!numUpdatedRows) throw new NotFoundError(`Prompt ${id} not found`);
    return { success: true, message: `System prompt ${id} updated` };
  }

  async deleteSystemPrompt(id: number) {
    if (isDefault(id)) {
      throw new ForbiddenError(
        "This is a default prompt and cannot be deleted",
      );
    }
    await this.promptRepository.delete(id);
    return { success: true, message: `System prompt ${id} deleted` };
  }

  // --- User Prompt Methods ---

  async getAllUserPrompts() {
    const templates = await this.userPromptRepository.getAll();
    return templates.map((template) => ({
      ...template,
      is_default: isDefault(template.id),
    }));
  }

  async getAllExplanationTypes() {
    const types = await this.db
      .getOrCreateConnection()
      .selectFrom("user_prompt_templates")
      .select("explanation_type")
      .distinct()
      .execute();
    return types.map((t) => t.explanation_type);
  }

  async createUserPrompt(
    templateName: string,
    explanationType: string,
    promptTemplate: string,
  ) {
    // Creates an inactive prompt. Use setUserPromptStatus to activate.
    return this.userPromptRepository.createPromptTemplate(
      templateName,
      explanationType,
      promptTemplate,
      "inactive",
    );
  }

  async setUserPromptStatus(id: number, status: "active" | "inactive") {
    if (status === "active") {
      const type = await this.userPromptRepository.getTypeById(id);
      if (!type) throw new NotFoundError(`Prompt ${id} not found`);
      await this.userPromptRepository.setInactiveByType(type);
    }
    await this.userPromptRepository.setStatus(id, status);
    return {
      success: true,
      message: `User prompt ${id} status set to ${status}`,
    };
  }

  async updateUserPrompt(id: number, promptTemplate: string) {
    if (isDefault(id)) {
      throw new ForbiddenError("This is a default prompt and cannot be edited");
    }
    const result = await this.userPromptRepository.updatePromptTemplate(
      id,
      promptTemplate,
    );
    if (!result.success) {
      throw new NotFoundError(
        `User prompt template ${id} not found or failed to update`,
      );
    }
    return {
      success: true,
      message: `User prompt template ${id} updated`,
    };
  }

  async deleteUserPrompt(id: number) {
    if (isDefault(id)) {
      throw new ForbiddenError(
        "This is a default prompt and cannot be deleted",
      );
    }
    await this.userPromptRepository.delete(id);
    return { success: true, message: `User prompt template ${id} deleted` };
  }

  // --- Restore Defaults Method ---

  async restoreDefaults() {
    const systemPrompt = await this.promptRepository.getFirstIdOfType("system");
    if (systemPrompt)
      await this.setSystemPromptStatus(systemPrompt, PromptStatusEnum.active);
    for (const id of PROTECTED_PROMPT_IDS)
      await this.setUserPromptStatus(id, "active");

    return {
      success: true,
      message: "Default prompts have been restored and set to active.",
    };
  }

  // --- Playground Method ---

  async testPrompts(request: PlaygroundRequest) {
    const {
      prompt_type,
      book_name,
      chapter_number,
      bible_version,
      model,
      effort,
      send_chapter_context,
    } = request;

    const connection = this.db.getOrCreateConnection();

    const version = await connection
      .selectFrom("bible_versions")
      .select(["id", "language_code"])
      .where("version_key", "=", bible_version)
      .executeTakeFirst();

    if (!version) {
      throw new NotFoundError(`Bible version ${bible_version} not found`);
    }

    const language = this.getLanguageName(version.language_code);
    const system_prompt = request.system_prompt.replaceAll(
      "{language}",
      language,
    );
    const user_prompt =
      prompt_type === "translate"
        ? request.user_prompt
        : request.user_prompt
            .replaceAll("{bookName}", book_name)
            .replaceAll("{chapterNumber}", chapter_number.toString())
            .replaceAll("{language}", language);

    let finalUserPrompt = "";
    let contextText = "";

    if (prompt_type === "translate") {
      // For translation, the user_prompt IS the text to translate
      // and system_prompt handles the instructions
      finalUserPrompt = user_prompt;
    } else {
      finalUserPrompt = this.getUserPrompt({
        explanationPrompt: user_prompt
          .replaceAll("{verseRange}", "all verses")
          .replaceAll("{verseRangeContext}", ""),
        language,
      });

      if (send_chapter_context) {
        const book = await connection
          .selectFrom("books")
          .where("name", "=", book_name)
          .select("book_id")
          .executeTakeFirst();
        if (!book) throw new NotFoundError(`Book ${book_name} not found`);

        const chapter = await connection
          .selectFrom("chapters")
          .where("book_id", "=", book.book_id)
          .where("chapter_number", "=", chapter_number)
          .select("chapter_id")
          .executeTakeFirst();
        if (!chapter)
          throw new NotFoundError(
            `Chapter ${chapter_number} not found for book ${book_name}`,
          );

        const verses = await connection
          .selectFrom("verses")
          .where("chapter_id", "=", chapter.chapter_id)
          .where("version_id", "=", version.id)
          .select(["verse_number", "text"])
          .orderBy("verse_number", "asc")
          .execute();

        if (!verses || verses.length === 0) {
          throw new NotFoundError(
            `No verses found for chapter ${chapter_number} in version ${bible_version}`,
          );
        }
        contextText = `\r\n\r\nBiblical Text (${book_name} ${chapter_number}):\r\n${verses.map((v) => `${v.verse_number}. ${v.text}`).join("\n")}`;
      }
    }

    // Check if we should use chunked generation for byline on long chapters
    if (
      prompt_type === "byline" &&
      send_chapter_context &&
      book_name &&
      chapter_number
    ) {
      const book = await connection
        .selectFrom("books")
        .where("name", "=", book_name)
        .select("book_id")
        .executeTakeFirst();

      if (book) {
        const chapter = await connection
          .selectFrom("chapters")
          .where("book_id", "=", book.book_id)
          .where("chapter_number", "=", chapter_number)
          .select("chapter_id")
          .executeTakeFirst();

        if (chapter) {
          const verses = await connection
            .selectFrom("verses")
            .where("chapter_id", "=", chapter.chapter_id)
            .where("version_id", "=", version.id)
            .select(["verse_number", "text"])
            .orderBy("verse_number", "asc")
            .execute();

          const verseRows = toBylineVerses(verses);

          if (shouldUseBylineChunking(prompt_type, verseRows.length)) {
            console.log(
              `[PLAYGROUND] Using chunked byline for ${book_name} ${chapter_number}: ${verseRows.length} verses`,
            );

            const result = await generateChunkedBylineParallel({
              verses: verseRows,
              bookName: book_name,
              chapterNumber: chapter_number,
              bylineTemplate: user_prompt,
              logPrefix: "[PLAYGROUND_BYLINE]",
              enforceSummaryMinimum: false,
              generateChunk: async ({ prompt }) =>
                this.generateText({
                  instructions: system_prompt,
                  input: prompt,
                  model,
                  effort,
                  max_output_tokens: request.max_output_tokens,
                }),
            });

            return { result };
          }
        }
      }
    }

    const fullPrompt = `${finalUserPrompt}${contextText}`;

    const aiResponse = await this.generateText({
      instructions: system_prompt,
      input: fullPrompt,
      model,
      effort,
      max_output_tokens: request.max_output_tokens,
    });

    return { result: aiResponse };
  }

  // --- Private Helpers ---

  private async generateText({
    instructions,
    input,
    model,
    effort,
    max_output_tokens,
  }: {
    instructions?: string;
    input: string;
    model: string;
    effort?: "low" | "medium" | "high";
    max_output_tokens?: number;
  }) {
    const response = await this.ai.responsesCreate({
      model,
      reasoningEffort: effort,
      instructions,
      input,
      maxOutputTokens: max_output_tokens || 50000,
    });
    return response.outputText;
  }

  private getLanguageName(code: string, locale = "en"): string {
    const display = new Intl.DisplayNames([locale], { type: "language" });
    return display.of(code) ?? display.of("en") ?? "English";
  }

  private getUserPrompt({
    explanationPrompt,
    language,
  }: { explanationPrompt: string; language: string }) {
    return `${explanationPrompt}\r\n\r\nThe response should be in ${language} using Markdown format only.`;
  }

  async getExistingExplanation(
    bookName: string,
    chapterNumber: number,
    bibleVersion: string,
    explanationType: string,
  ) {
    const connection = this.db.getOrCreateConnection();

    // Get bible version
    const version = await connection
      .selectFrom("bible_versions")
      .select(["id", "language_code"])
      .where("version_key", "=", bibleVersion)
      .executeTakeFirst();

    if (!version) {
      return null; // Bible version not found
    }

    // Get book
    const book = await connection
      .selectFrom("books")
      .where("name", "=", bookName)
      .select("book_id")
      .executeTakeFirst();

    if (!book) {
      return null; // Book not found
    }

    // Get chapter_id for the specific book and chapter
    const chapter = await connection
      .selectFrom("chapters")
      .where("book_id", "=", book.book_id)
      .where("chapter_number", "=", chapterNumber)
      .select("chapter_id")
      .executeTakeFirst();

    if (!chapter) {
      return null; // Chapter not found
    }

    // Get explanation using chapter_id
    const explanation = await connection
      .selectFrom("explanations")
      .where("chapter_id", "=", chapter.chapter_id)
      .where("language_code", "=", version.language_code)
      .where("type", "=", explanationType as ExplanationTypeEnum)
      .where("is_active", "=", true)
      .select("explanation")
      .executeTakeFirst();

    return explanation?.explanation || null;
  }
}
