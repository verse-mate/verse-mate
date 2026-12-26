import { describe, expect, it, mock } from "bun:test";
import { newTab, render, screen, userEvent, within } from "../../../test/dom";

const { AdminButton } = await import("./AdminButton");
const { Field } = await import("./Field");
const { Listing } = await import("./Listing");
const { Outcome, useOutcome } = await import("./Outcome");
const { Question } = await import("./Question");

const announced = (role: "alert" | "status") =>
  screen
    .getAllByRole(role)
    .map((region) => region.textContent)
    .filter(Boolean);

function Saving({ save }: { save: () => Promise<unknown> }) {
  const outcome = useOutcome();
  return (
    <>
      <Outcome {...outcome} />
      <AdminButton
        onClick={() =>
          outcome.attempt(save, {
            done: "The description was saved.",
            failed: "The description was not saved.",
          })
        }
      >
        Save Description
      </AdminButton>
    </>
  );
}

describe("what became of an action", () => {
  const press = () =>
    userEvent.click(screen.getByRole("button", { name: "Save Description" }));

  it("tells a failure at once and keeps it until the next attempt", async () => {
    newTab().open("/admin/feature-flags");
    let finish = () => {};
    const save = mock(async (): Promise<unknown> => {
      throw new Error("Bearer token not in redis");
    });
    render(<Saving save={save} />);

    await press();
    expect(announced("alert")).toEqual(["The description was not saved."]);
    expect(announced("status")).toEqual([]);

    save.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await press();
    expect(announced("alert")).toEqual([]);

    finish();
    await screen.findByText("The description was saved.");
    expect(announced("status")).toEqual(["The description was saved."]);
    expect(announced("alert")).toEqual([]);
  });

  it("takes an answer the API refused as a failure", async () => {
    newTab().open("/admin/feature-flags");
    render(<Saving save={async () => ({ error: { status: 500 } })} />);

    await press();

    expect(announced("alert")).toEqual(["The description was not saved."]);
  });

  it("leaves the focus on the button", async () => {
    newTab().open("/admin/feature-flags");
    render(<Saving save={async () => {}} />);

    await press();

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Save Description" }),
    );
  });
});

describe("a list", () => {
  const people = (props: {
    loading?: boolean;
    failed?: boolean;
    items?: string[];
  }) => (
    <Listing
      what="the people"
      empty="Nobody has signed up yet."
      items={[] as string[]}
      onRetry={() => {}}
      {...props}
    >
      {(names) => (
        <ul>
          {names.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      )}
    </Listing>
  );

  it("tells loading, empty and not loaded apart", () => {
    newTab().open("/admin/users");
    const { rerender } = render(people({ loading: true }));
    expect(announced("status")).toEqual(["Loading the people"]);
    expect(screen.queryByText("Nobody has signed up yet.")).toBeNull();

    rerender(people({ failed: true }));
    const failure = screen.getByRole("alert");
    expect(failure.textContent).toContain("Could not load the people.");
    expect(
      within(failure).getByRole("button", { name: "Try Again" }),
    ).toBeDefined();
    expect(screen.queryByText("Nobody has signed up yet.")).toBeNull();

    rerender(people({}));
    expect(screen.getByText("Nobody has signed up yet.")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks again when told to", async () => {
    newTab().open("/admin/users");
    const again = mock(() => {});
    render(
      <Listing
        what="the people"
        empty=""
        items={undefined}
        failed
        onRetry={again}
      >
        {() => null}
      </Listing>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Try Again" }));

    expect(again).toHaveBeenCalledTimes(1);
  });

  it("keeps the focus on Try Again while it loads, then moves it to the list", async () => {
    newTab().open("/admin/users");
    const { rerender } = render(people({ failed: true }));
    const tryAgain = screen.getByRole("button", { name: "Try Again" });

    await userEvent.click(tryAgain);
    rerender(people({ items: undefined }));
    expect(document.activeElement).toBe(tryAgain);
    expect(tryAgain.getAttribute("aria-disabled")).toBe("true");
    expect(announced("alert")[0]).toContain("Loading the people.");

    rerender(people({ failed: true, items: undefined }));
    expect(document.activeElement).toBe(tryAgain);
    expect(tryAgain.hasAttribute("aria-disabled")).toBe(false);
    expect(announced("alert")[0]).toContain("Could not load the people.");

    await userEvent.click(tryAgain);
    rerender(people({ items: ["Dana"] }));
    expect(document.activeElement?.textContent).toBe("Dana");
  });

  it("leaves the focus alone when nobody asked again", () => {
    newTab().open("/admin/users");
    const { rerender } = render(people({ failed: true }));

    rerender(people({ items: ["Dana"] }));

    expect(document.activeElement).toBe(document.body);
  });
});

describe("a button that has nothing to do yet", () => {
  it("can be reached, says so, and does nothing", async () => {
    newTab().open("/admin/feature-flags");
    const act = mock(() => {});
    const submit = mock((event: { preventDefault: () => void }) =>
      event.preventDefault(),
    );
    render(
      <form onSubmit={submit}>
        <AdminButton off type="submit" onClick={act}>
          Save Rollout
        </AdminButton>
      </form>,
    );

    await userEvent.tab();
    const button = screen.getByRole("button", { name: "Save Rollout" });
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(button);

    expect(act).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });
});

describe("a field", () => {
  it("is named by its label and described by its hint and its error", () => {
    newTab().open("/admin/notifications");
    render(
      <Field
        label="Deep link (optional)"
        hint="Starts with versemate://."
        error="That is not a link to the app."
      >
        <input />
      </Field>,
    );

    const field = screen.getByRole("textbox", { name: "Deep link (optional)" });
    const described = (field.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(described).toEqual([
      "Starts with versemate://.",
      "That is not a link to the app.",
    ]);
    expect(field.getAttribute("aria-invalid")).toBe("true");
  });
});

describe("a question", () => {
  it("can be left with Escape, but not while its answer is being saved", async () => {
    newTab().open("/admin/feature-flags");
    const close = mock(() => {});
    const question = (saving: boolean) => (
      <Question
        title="Lower it?"
        saving={saving}
        onClose={close}
        answers={null}
      >
        <p>Some accounts lose it.</p>
      </Question>
    );
    const { rerender } = render(question(true));

    await userEvent.keyboard("{Escape}");
    expect(close).not.toHaveBeenCalled();

    rerender(question(false));
    await userEvent.keyboard("{Escape}");
    expect(close).toHaveBeenCalledTimes(1);
  });
});
