import { describe, expect, it } from "bun:test";
import { apiAnswers, screen, userEvent, waitFor } from "../../../test/dom";
import { openSection } from "../frame/section.test-helpers";

const { ExplanationRegeneration } = await import("./ExplanationRegeneration");

function aBackend() {
  const backend = { status: 200, asked: [] as unknown[] };
  apiAnswers((path, init) => {
    if (path !== "/admin/explanation/regenerate") return undefined;
    backend.asked.push(JSON.parse(String(init?.body)));
    return Response.json({ success: true }, { status: backend.status });
  });
  return backend;
}

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;
const ask = () =>
  screen.getByRole("button", { name: "Regenerate Explanation" });

const told = (role: "alert" | "status") =>
  screen
    .queryAllByRole(role)
    .map((region) => region.textContent)
    .filter(Boolean);

const open = async () => {
  openSection("/admin/regeneration", <ExplanationRegeneration />);
  await userEvent.selectOptions(field("Bible Version"), "KJV");
  await userEvent.selectOptions(field("Explanation Type"), "Detailed");
  await userEvent.type(field("Book ID"), "19");
  expect(ask().getAttribute("aria-disabled")).toBe("true");
  await userEvent.type(field("Chapter ID"), "23");
};

describe("Regeneration", () => {
  it("asks for the explanation chosen and starts over", async () => {
    const backend = aBackend();
    await open();

    await userEvent.click(ask());

    await waitFor(() =>
      expect(told("status")).toEqual([
        "A new Detailed for book 19, chapter 23 was asked for.",
      ]),
    );
    expect(backend.asked).toEqual([
      {
        bookId: 19,
        chapterNumber: 23,
        explanationType: "detailed",
        bibleVersion: "KJV",
      },
    ]);
    expect(field("Bible Version").value).toBe("NASB1995");
    expect(field("Book ID").value).toBe("");
  });

  it("says that nothing was asked for when it is refused, and why when there is nothing to replace", async () => {
    const backend = aBackend();
    await open();

    for (const [status, sentence] of [
      [400, "Nothing was asked for. Try again."],
      [
        502,
        "We couldn’t confirm that a new Detailed for book 19, chapter 23 was asked for. Look at it in Explanations in a few minutes before you try again.",
      ],
      [404, "There is no Detailed for book 19, chapter 23 in KJV to replace."],
    ] as const) {
      backend.status = status;
      await userEvent.click(ask());
      await waitFor(() => expect(told("alert")).toEqual([sentence]));
      expect(field("Chapter ID").value).toBe("23");
    }
  });
});
