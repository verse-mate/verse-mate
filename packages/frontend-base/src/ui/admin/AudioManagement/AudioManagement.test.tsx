import { describe, expect, it } from "bun:test";
import {
  apiAnswers,
  screen,
  userEvent,
  waitFor,
  within,
} from "../../../test/dom";
import { openSection } from "../frame/section.test-helpers";

const { AudioManagement } = await import("./AudioManagement");

const anAudio = (explanation_id: number, more = {}) => ({
  audio_id: `audio-${explanation_id}`,
  explanation_id,
  chapter_id: explanation_id,
  book_id: 19,
  chapter_number: explanation_id,
  explanation_type: "summary",
  language_code: "en",
  voice: "alloy",
  duration_seconds: 63,
  generated_at: "2026-12-01T12:00:00.000Z",
  tts_provider: "openai",
  tts_model: "a-model",
  content_hash: "a-hash",
  storage_key: "a-key",
  status: "current",
  ...more,
});

const missing = { audio_id: null, status: "missing", duration_seconds: null };

function aBackend({ total = 2 } = {}) {
  const backend = {
    status: 200,
    queued: undefined as number | undefined,
    lists: [] as string[],
    asked: [] as unknown[],
    deleted: [] as string[],
  };
  apiAnswers((path, init) => {
    const [address, query = ""] = path.split("?");
    const base = "/admin/explanations/audio";
    if (address === `${base}/regenerate`) {
      const body = JSON.parse(String(init?.body));
      backend.asked.push(body);
      return Response.json(
        { batch_id: "one", job_count: backend.queued ?? 1 },
        { status: backend.status },
      );
    }
    if (init?.method === "DELETE") {
      backend.deleted.push(address.replace(`${base}/`, ""));
      return new Response(null, { status: 204 });
    }
    if (address.replace(/\/$/, "") !== base) return undefined;
    backend.lists.push(query);
    const stale = query.includes("isStale=true");
    return Response.json({
      total: stale ? 1 : total,
      rows: stale
        ? [anAudio(3, { status: "stale" })]
        : [anAudio(1), anAudio(2, missing)],
    });
  });
  return backend;
}

const open = async () => {
  openSection("/admin/audio", <AudioManagement />);
  return screen.findByRole("table");
};

const press = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));

const told = (role: "alert" | "status") =>
  screen
    .queryAllByRole(role)
    .map((region) => region.textContent)
    .filter(Boolean);

describe("Audio", () => {
  it("shows what each explanation has, and more on request", async () => {
    aBackend({ total: 240 });
    const table = await open();

    expect(screen.getByText("The first 2 of 240 explanations")).toBeTruthy();
    const [, first, second] = within(table).getAllByRole("row");
    expect(first.textContent).toContain("19 / 1summaryenCurrent1:03");
    expect(second.textContent).toContain("19 / 2summaryenMissing");
    expect(
      within(second).queryByRole("button", { name: /^Delete/ }),
    ).toBeNull();

    await press("Details: 19 / 1, summary, en");
    expect(screen.getByText("a-hash")).toBeTruthy();
    await press("Hide details: 19 / 1, summary, en");
    expect(screen.queryByText("a-hash")).toBeNull();
  });

  it("asks before it makes every audio of a language again", async () => {
    const backend = aBackend({ total: 240 });
    await open();
    await userEvent.type(screen.getByLabelText("Language"), "en");
    await waitFor(() => expect(backend.lists.at(-1)).toContain("language=en"));
    await screen.findByRole("table");

    await press("Regenerate Audio");
    const question = screen.getByRole("dialog");
    expect(question.textContent).toContain("Regenerate 240 audios?");
    expect(backend.asked).toEqual([]);

    backend.queued = 238;
    await press("Regenerate 240");
    await waitFor(() =>
      expect(told("status")).toEqual(["238 new audios were asked for."]),
    );
    expect(backend.asked).toEqual([{ filters: { languageCode: "en" } }]);
  });

  it("makes only the stale ones again when only those are shown", async () => {
    const backend = aBackend();
    await open();
    await userEvent.click(screen.getByLabelText("Stale only"));
    await screen.findByText("1 explanation");

    await press("Regenerate Audio");
    await press("Regenerate 1");

    await waitFor(() =>
      expect(told("status")).toEqual(["1 new audio was asked for."]),
    );
    expect(backend.asked).toEqual([{ explanationIds: [3] }]);
  });

  it("makes one again, or stops using it", async () => {
    const backend = aBackend();
    await open();

    await press("Regenerate: 19 / 2, summary, en");
    await waitFor(() =>
      expect(told("status")).toEqual([
        "A new audio for 19 / 2, summary, en was asked for.",
      ]),
    );
    expect(backend.asked).toEqual([{ explanationIds: [2] }]);

    backend.queued = 0;
    await press("Regenerate: 19 / 2, summary, en");
    await waitFor(() =>
      expect(told("status")).toEqual([
        "A new audio for 19 / 2, summary, en was already on its way.",
      ]),
    );

    await press("Delete: 19 / 1, summary, en");
    await waitFor(() =>
      expect(told("status")).toEqual([
        "The audio for 19 / 1, summary, en is no longer used.",
      ]),
    );
    expect(backend.deleted).toEqual(["audio-1"]);
  });

  it("says when nothing was asked for", async () => {
    const backend = aBackend();
    backend.status = 400;
    await open();

    await press("Regenerate: 19 / 1, summary, en");

    await waitFor(() =>
      expect(told("alert")).toEqual([
        "Nothing was asked for 19 / 1, summary, en. Try again.",
      ]),
    );
  });
});
