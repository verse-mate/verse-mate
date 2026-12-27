import { describe, expect, it, mock } from "bun:test";
import type { ReactNode } from "react";
import {
  act,
  expectFocus,
  newTab,
  render,
  screen,
  userEvent,
  within,
} from "../../../test/dom";

const { AdminButton } = await import("./AdminButton");
const { Field } = await import("./Field");
const { Listing } = await import("./Listing");
const { Outcome, useOutcome } = await import("./Outcome");
const { Question } = await import("./Question");
const { WideTable } = await import("./WideTable");
const { useChange } = await import("./useChange");
const { QueryClient, QueryClientProvider } = await import(
  "@tanstack/react-query"
);

const announced = (role: "alert" | "status") =>
  screen
    .getAllByRole(role)
    .map((region) => region.textContent)
    .filter(Boolean);

const Queries = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    {children}
  </QueryClientProvider>
);

function Saving({ save }: { save: () => Promise<unknown> }) {
  const outcome = useOutcome();
  const { saving, change } = useChange(outcome.attempt, ["description"]);
  return (
    <>
      <Outcome {...outcome} />
      <AdminButton
        off={saving}
        onClick={() =>
          change(save, {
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

function SavingTwo({ saves }: { saves: Record<string, () => Promise<void>> }) {
  const outcome = useOutcome();
  return (
    <>
      <Outcome {...outcome} />
      {Object.entries(saves).map(([name, save]) => (
        <AdminButton
          key={name}
          onClick={() =>
            outcome.attempt(save, {
              done: `${name} was saved.`,
              failed: `${name} was not saved.`,
            })
          }
        >
          {name}
        </AdminButton>
      ))}
    </>
  );
}

describe("what became of an action", () => {
  const press = () =>
    userEvent.click(screen.getByRole("button", { name: "Save Description" }));

  it.each([
    ["coach was not saved.", "plans was saved."],
    ["coach was not saved. plans was not saved.", ""],
  ])(
    "keeps the failure of one action when another ends after it: %s",
    async (failures, success) => {
      newTab().open("/admin/feature-flags");
      const ends: Record<string, (works: boolean) => void> = {};
      const save = (name: string) => () =>
        new Promise<void>((done, fail) => {
          ends[name] = (works) => (works ? done() : fail(new Error(name)));
        });
      render(
        <SavingTwo saves={{ coach: save("coach"), plans: save("plans") }} />,
      );
      await userEvent.click(screen.getByRole("button", { name: "coach" }));
      await userEvent.click(screen.getByRole("button", { name: "plans" }));

      await act(async () => ends.coach(false));
      await act(async () => ends.plans(success !== ""));

      expect(announced("alert")).toEqual([failures]);
      expect(announced("status").join("")).toBe(success);
    },
  );

  it("tells a failure at once and keeps it until the next attempt", async () => {
    newTab().open("/admin/feature-flags");
    let finish = () => {};
    const save = mock(async (): Promise<unknown> => {
      throw new Error("Bearer token not in redis");
    });
    render(<Saving save={save} />, { wrapper: Queries });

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
    render(<Saving save={async () => ({ error: { status: 500 } })} />, {
      wrapper: Queries,
    });

    await press();

    expect(announced("alert")).toEqual(["The description was not saved."]);
  });

  it("leaves the focus on the button, which does nothing while it saves", async () => {
    newTab().open("/admin/feature-flags");
    const { promise, resolve } = Promise.withResolvers<void>();
    const save = mock(() => promise);
    render(<Saving save={save} />, { wrapper: Queries });

    await press();
    await press();
    expect(save).toHaveBeenCalledTimes(1);
    expectFocus(screen.getByRole("button", { name: "Save Description" }));

    await act(async () => resolve());
    expectFocus(screen.getByRole("button", { name: "Save Description" }));
  });
});

describe("a list", () => {
  const people = (props: {
    failed?: boolean;
    items?: string[];
    onRetry?: () => Promise<void>;
  }) => (
    <Listing
      what="the people"
      empty="Nobody has signed up yet."
      items={[] as string[]}
      onRetry={async () => {}}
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
    const { rerender } = render(people({ items: undefined }));
    expect(announced("status")).toEqual(["Loading the people"]);
    expect(screen.queryByText("Nobody has signed up yet.")).toBeNull();

    rerender(people({ failed: true, items: undefined }));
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

  it("keeps the focus on Try Again while it loads, then moves it to the list", async () => {
    newTab().open("/admin/users");
    const answers: (() => void)[] = [];
    const onRetry = () =>
      new Promise<void>((arrive) => {
        answers.push(arrive);
      });
    const lost = { failed: true, items: undefined, onRetry };
    const { rerender } = render(people(lost));
    const tryAgain = screen.getByRole("button", { name: "Try Again" });

    await userEvent.click(tryAgain);
    rerender(people({ ...lost, failed: false }));
    expectFocus(tryAgain);
    expect(tryAgain.getAttribute("aria-disabled")).toBe("true");
    expect(announced("alert")[0]).toContain("Loading the people.");

    rerender(people(lost));
    await act(async () => answers[0]());
    expectFocus(tryAgain);
    expect(tryAgain.hasAttribute("aria-disabled")).toBe(false);
    expect(announced("alert")[0]).toContain("Could not load the people.");

    await userEvent.click(tryAgain);
    rerender(people({ items: ["Dana"], onRetry }));
    await act(async () => answers[1]());
    expect(document.activeElement?.textContent).toBe("Dana");
  });

  it("keeps a list that could not be read again, and says that it may be old", async () => {
    newTab().open("/admin/users");
    const { rerender } = render(people({ items: ["Dana"] }));
    const dana = screen.getByText("Dana");

    rerender(people({ items: ["Dana"], failed: true }));

    expect(dana.isConnected).toBe(true);
    expect(announced("alert")[0]).toContain(
      "Could not load the people again, so this may be old.",
    );
  });

  it("leaves the focus alone when nobody asked again", () => {
    newTab().open("/admin/users");
    const { rerender } = render(people({ failed: true, items: undefined }));

    rerender(people({ items: ["Dana"] }));

    expectFocus(document.body);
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
    expectFocus(button);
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

describe("WideTable", () => {
  it("brings the button that Tab reaches into view", async () => {
    render(
      <WideTable>
        <tbody>
          <tr>
            <td>
              <button type="button">Delete</button>
            </td>
          </tr>
        </tbody>
      </WideTable>,
    );
    const button = screen.getByRole("button", { name: "Delete" });
    const shown = mock();
    button.scrollIntoView = shown;
    await userEvent.tab();

    expect(shown).toHaveBeenCalled();
  });
});
