import { describe, expect, it } from "bun:test";
import { AI_MODERATION_CATEGORIES } from "./ai-provider.interface";
import { OpenAiProvider } from "./openai.provider";
import { StubAiProvider } from "./stub.provider";

const scores = (over: Record<string, unknown> = {}) => ({
  ...Object.fromEntries(AI_MODERATION_CATEGORIES.map((name) => [name, 0.01])),
  ...over,
});

function openAi(
  create: (body: unknown, options: { signal?: AbortSignal }) => unknown,
) {
  const provider = new OpenAiProvider("test-key");
  (provider as unknown as { client: unknown }).client = {
    moderations: { create },
  };
  return provider;
}

const outcome = (answer: Promise<unknown>) =>
  answer.then(
    () => "answered",
    () => "no answer",
  );

describe("OpenAiProvider moderate", () => {
  it("sends the text alone to the current moderation model and gives its scores", async () => {
    const sent: unknown[] = [];
    const provider = openAi(async (body) => {
      sent.push(body);
      return { results: [{ category_scores: scores({ hate: 0.9 }) }] };
    });

    const answer = await provider.moderate({ text: "some words" });

    expect(sent).toEqual([
      { model: "omni-moderation-latest", input: "some words" },
    ]);
    expect(answer.hate).toBe(0.9);
    expect(answer["sexual/minors"]).toBe(0.01);
  });

  it("gives no answer when it is stopped before one arrives", async () => {
    const provider = openAi(
      (_body, { signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );

    expect(
      await outcome(
        provider.moderate({ text: "words", signal: AbortSignal.timeout(5) }),
      ),
    ).toBe("no answer");
  });

  it.each([
    ["nothing", {}],
    ["no result", { results: [] }],
    ["a missing category", { results: [{ category_scores: { hate: 0.1 } }] }],
    [
      "a score that is not a number",
      { results: [{ category_scores: scores({ sexual: "high" }) }] },
    ],
  ])("gives no answer when it reads %s", async (_name, response) => {
    const provider = openAi(async () => response);

    expect(await outcome(provider.moderate({ text: "words" }))).toBe(
      "no answer",
    );
  });
});

describe("OpenAiProvider chatComplete with a caller's limit", () => {
  it("gives no answer when the caller stops it", async () => {
    const provider = new OpenAiProvider("test-key");
    (provider as unknown as { client: unknown }).client = {
      responses: {
        create: (_body: unknown, { signal }: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      },
    };

    expect(
      await outcome(
        provider.chatComplete({
          model: "gpt-6-luna",
          messages: [{ role: "user", content: "words" }],
          signal: AbortSignal.timeout(5),
        }),
      ),
    ).toBe("no answer");
  });
});

describe("StubAiProvider moderate", () => {
  it.each([...AI_MODERATION_CATEGORIES])(
    "scores %s when the text names it, and nothing else",
    async (category) => {
      const answer = await new StubAiProvider().moderate({
        text: `a comment with [${category}]`,
      });

      expect(answer).toEqual(
        Object.fromEntries(
          AI_MODERATION_CATEGORIES.map((name) => [
            name,
            name === category ? 1 : 0,
          ]),
        ) as typeof answer,
      );
    },
  );
});
