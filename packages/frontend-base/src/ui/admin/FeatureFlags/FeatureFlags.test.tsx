import { describe, expect, it } from "bun:test";
import {
  apiAnswers,
  expectFocus,
  expectNone,
  screen,
  userEvent,
  waitFor,
  within,
} from "../../../test/dom";
import { openSection } from "../frame/section.test-helpers";
import type { AdminFlag, AdminPin } from "./featureFlagsAdminApi";

const { FeatureFlags } = await import("./FeatureFlags");

const aFlag = (key: string, others: Partial<AdminFlag> = {}): AdminFlag => ({
  key,
  description: "Reading plans in the app",
  enabled: false,
  rollout: 50,
  declared: true,
  pinned_on: 0,
  pinned_off: 0,
  updated_by_email: "sam.ortiz@example.test",
  updated_at: "2024-03-04T12:00:00.000Z",
  ...others,
});

const aPin = (name: string, enabled = true): AdminPin => ({
  user_id: name,
  email: `${name}@example.test`,
  enabled,
  created_by_email: null,
  created_at: "2024-03-04T12:00:00.000Z",
});

const refused = (status: number) =>
  Response.json({ message: "Bearer token not in redis" }, { status });

function aBackend(...flags: AdminFlag[]) {
  const backend = {
    flags: flags.length ? flags : [aFlag("reading-plans")],
    pins: {} as Record<string, AdminPin[]>,
    refuses: {} as Record<string, number>,
    holds: {} as Record<string, Promise<void>>,
    sent: [] as string[],
    answer(method: string, path: string, init?: RequestInit) {
      const [, , , key, , userId] = path.split("/");
      if (path === "/admin/features") return Response.json(backend.flags);
      if (!path.startsWith("/admin/features/")) return undefined;
      if (method === "GET") return Response.json(backend.pins[key] ?? []);
      if (userId)
        backend.pins[key] = backend.pins[key].filter(
          ({ user_id }) => user_id !== userId,
        );
      else if (method === "DELETE")
        backend.flags = backend.flags.filter((flag) => flag.key !== key);
      else if (!path.endsWith("/overrides"))
        backend.flags = backend.flags.map((flag) =>
          flag.key === key
            ? { ...flag, ...JSON.parse(String(init?.body)) }
            : flag,
        );
      return Response.json({ success: true });
    },
  };
  apiAnswers(async (path, init) => {
    const method = init?.method ?? "GET";
    const refusal = backend.refuses[`${method} ${path}`];
    if (method !== "GET")
      backend.sent.push([method, path, init?.body].filter(Boolean).join(" "));
    await backend.holds[`${method} ${path}`];
    if (refusal && refusal < 502) return refused(refusal);
    const answer = backend.answer(method, path, init);
    return refusal ? refused(refusal) : answer;
  });
  return backend;
}
const open = () => openSection("/admin/feature-flags", <FeatureFlags />);

const FLAG = "/admin/features/reading-plans";

const held = () => {
  let release = () => {};
  const until = new Promise<void>((done) => {
    release = done;
  });
  return { until, release };
};

const everyone = (flag: ReturnType<typeof within>) =>
  flag.getByRole("switch", { name: "On for everyone" });

const press = (flag: ReturnType<typeof within>, name: string) =>
  userEvent.click(flag.getByRole("button", { name }));

const flagOf = async (key: string) =>
  within(await screen.findByRole("region", { name: key }));

const retype = async (field: HTMLElement, text: string) => {
  await userEvent.clear(field);
  await userEvent.type(field, text);
};

const told = (role: "alert" | "status") =>
  screen
    .queryAllByRole(role)
    .map((region) => region.textContent)
    .filter(Boolean);

describe("Feature Flags", () => {
  it("asks before a rollout turns a feature off for people who have it", async () => {
    const backend = aBackend();
    open();
    const flag = await flagOf("reading-plans");
    await retype(flag.getByLabelText("Rollout, in %"), "10");

    const save = flag.getByRole("button", { name: "Save Rollout" });
    await userEvent.click(save);
    const question = within(await screen.findByRole("dialog"));
    question.getByText("Lower reading-plans from 50% to 10%?");
    question.getByText(
      "This turns the feature off for accounts that have it now.",
    );
    await userEvent.click(question.getByRole("button", { name: "Cancel" }));
    expect(backend.sent).toEqual([]);

    await userEvent.click(save);
    await userEvent.click(
      await screen.findByRole("button", { name: "Lower Rollout" }),
    );
    await waitFor(() =>
      expect(told("status")).toEqual(["reading-plans was saved."]),
    );
    expect(backend.sent).toEqual([
      'PUT /admin/features/reading-plans {"rollout":10}',
    ]);
  });

  it("widens a rollout without asking, and refuses what is not a percentage", async () => {
    const backend = aBackend();
    open();
    const flag = await flagOf("reading-plans");
    const rollout = flag.getByLabelText("Rollout, in %");

    await retype(rollout, "101");
    await press(flag, "Save Rollout");
    flag.getByText("Write a whole number from 0 to 100.");
    expectFocus(rollout);
    expect(backend.sent).toEqual([]);

    await retype(rollout, "80{Enter}");
    await waitFor(() => expect(backend.sent).toHaveLength(1));
    expect(flag.queryByText("Write a whole number from 0 to 100.")).toBeNull();
    expect(screen.queryAllByRole("dialog")).toHaveLength(0);
  });

  it("keeps what is typed in one field when another is saved", async () => {
    const backend = aBackend();
    open();
    const flag = await flagOf("reading-plans");
    const description = flag.getByLabelText("Description") as HTMLInputElement;
    await retype(description, "Plans, with friends");

    await userEvent.click(
      flag.getByRole("switch", { name: "On for everyone" }),
    );

    await waitFor(() =>
      expect(
        flag
          .getByRole("switch", { name: "On for everyone" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(backend.sent).toEqual([
      'PUT /admin/features/reading-plans {"enabled":true}',
    ]);
    expect(description.isConnected).toBe(true);
    expect(description.value).toBe("Plans, with friends");
  });

  it("says why an account was not pinned and keeps the email", async () => {
    const backend = aBackend();
    const pins = "/admin/features/reading-plans/overrides";
    open();
    const flag = await flagOf("reading-plans");
    const email = flag.getByLabelText("Account email") as HTMLInputElement;
    await userEvent.type(email, "nobody@example.test");

    for (const [status, sentence] of [
      [404, "No account has the email nobody@example.test."],
      [409, "More than one account has the email nobody@example.test."],
      [400, "nobody@example.test was not pinned. Try again."],
    ] as const) {
      backend.refuses[`PUT ${pins}`] = status;
      await userEvent.click(flag.getByRole("button", { name: "Pin On" }));
      await waitFor(() => expect(told("alert")).toEqual([sentence]));
      expect(email.value).toBe("nobody@example.test");
    }
  });

  it("tells nobody pinned from pins that did not load", async () => {
    const backend = aBackend(aFlag("reading-plans"), aFlag("coach"));
    backend.refuses["GET /admin/features/coach/overrides"] = 500;
    open();

    const plans = await flagOf("reading-plans");
    await plans.findByText("No accounts pinned.");
    const coach = await flagOf("coach");
    await coach.findByText("Could not load the pinned accounts.");
    expectNone(coach.queryByText("No accounts pinned."));

    backend.refuses = {};
    backend.pins.coach = [aPin("dana")];
    await press(coach, "Try Again");
    await coach.findByText("dana@example.test");
  });

  it("counts the accounts pinned on apart from the ones pinned off", async () => {
    aBackend(aFlag("reading-plans", { pinned_on: 3, pinned_off: 1 }));
    open();

    const flag = await flagOf("reading-plans");
    flag.getByText("3 on, 1 off");
  });

  it("does not lose the place on the page when an account is unpinned", async () => {
    const backend = aBackend();
    backend.pins["reading-plans"] = [aPin("dana"), aPin("teo", false)];
    open();
    const flag = await flagOf("reading-plans");
    await flag.findByText("Off, by a removed account, March 4, 2024");

    await userEvent.click(
      await flag.findByRole("button", { name: "Unpin dana@example.test" }),
    );

    await waitFor(() => expectNone(flag.queryByText("dana@example.test")));
    await waitFor(() =>
      expectFocus(flag.getByRole("heading", { name: /Pinned accounts/ })),
    );
    expect(told("status")).toEqual(["dana@example.test was unpinned."]);
  });

  it("offers to delete only a flag that nothing uses any more", async () => {
    const backend = aBackend(
      aFlag("reading-plans"),
      aFlag("old-one", { declared: false }),
    );
    open();
    const plans = await flagOf("reading-plans");
    const old = await flagOf("old-one");
    expect(plans.queryByRole("button", { name: "Delete Flag" })).toBeNull();
    old.getByText("Nothing uses this flag any more.");

    await userEvent.click(old.getByRole("button", { name: "Delete Flag" }));

    await waitFor(() =>
      expectNone(screen.queryByRole("region", { name: "old-one" })),
    );
    expect(backend.sent).toEqual(["DELETE /admin/features/old-one"]);
    expect(told("status")).toEqual(["old-one was deleted."]);
    await waitFor(() => expectFocus(screen.getByRole("main")));
  });

  it("says that the flags did not load", async () => {
    const backend = aBackend();
    backend.refuses["GET /admin/features"] = 500;
    open();

    await screen.findByText("Could not load the flags.");
  });

  it("sends what each control says, and nothing else", async () => {
    const backend = aBackend(aFlag("reading-plans", { enabled: true }));
    open();
    const flag = await flagOf("reading-plans");

    await userEvent.click(everyone(flag));
    await retype(flag.getByLabelText("Description"), "Plans with friends");
    await press(flag, "Save Description");
    const email = flag.getByLabelText("Account email") as HTMLInputElement;
    for (const [name, sentence] of [
      ["Pin On", "dana@example.test was pinned on."],
      ["Pin Off", "dana@example.test was pinned off."],
    ]) {
      await userEvent.type(email, " dana@example.test ");
      await press(flag, name);
      await waitFor(() => expect(told("status")).toEqual([sentence]));
      expect(email.value).toBe("");
    }

    expect(backend.sent).toEqual([
      `PUT ${FLAG} {"enabled":false}`,
      `PUT ${FLAG} {"description":"Plans with friends"}`,
      `PUT ${FLAG}/overrides {"email":"dana@example.test","enabled":true}`,
      `PUT ${FLAG}/overrides {"email":"dana@example.test","enabled":false}`,
    ]);
  });

  it.each([
    ["Description", "Plans with friends", "Save Description"],
    ["Rollout, in %", "80", "Save Rollout"],
  ])(
    "keeps the %s that was typed when saving fails",
    async (label, text, name) => {
      const backend = aBackend();
      backend.refuses[`PUT ${FLAG}`] = 400;
      open();
      const flag = await flagOf("reading-plans");
      const field = flag.getByLabelText(label) as HTMLInputElement;
      await retype(field, text);

      await press(flag, name);

      await waitFor(() =>
        expect(told("alert")).toEqual([
          "reading-plans was not saved. Try again.",
        ]),
      );
      expect(field.value).toBe(text);
    },
  );

  it("says what is still there when a deletion or an unpin is refused", async () => {
    const backend = aBackend(aFlag("old-one", { declared: false }));
    backend.pins["old-one"] = [aPin("dana")];
    backend.refuses["DELETE /admin/features/old-one"] = 400;
    backend.refuses["DELETE /admin/features/old-one/overrides/dana"] = 400;
    open();
    const old = await flagOf("old-one");

    await userEvent.click(
      await old.findByRole("button", { name: "Unpin dana@example.test" }),
    );
    await waitFor(() =>
      expect(told("alert")).toEqual([
        "dana@example.test is still pinned. Try again.",
      ]),
    );
    await press(old, "Delete Flag");
    await waitFor(() =>
      expect(told("alert")).toEqual(["old-one was not deleted. Try again."]),
    );
    old.getByText("dana@example.test");
  });

  it.each([
    ["Save Rollout", `PUT ${FLAG}`, "Rollout, in %", "80"],
    ["Save Description", `PUT ${FLAG}`, "Description", "Plans with friends"],
    ["Pin On", `PUT ${FLAG}/overrides`, "Account email", "dana@example.test"],
    ["Pin Off", `PUT ${FLAG}/overrides`, "Account email", "dana@example.test"],
  ])(
    "%s pressed twice asks for one change",
    async (name, asks, label, text) => {
      const backend = aBackend();
      const { until, release } = held();
      backend.holds[asks] = until;
      open();
      const flag = await flagOf("reading-plans");
      await retype(flag.getByLabelText(label), text);

      await press(flag, name);
      await press(flag, name);
      release();

      await waitFor(() => expect(told("status")).toHaveLength(1));
      expect(backend.sent).toHaveLength(1);
    },
  );

  it("leaves the focus with who is typing when a slow deletion ends", async () => {
    const backend = aBackend(
      aFlag("reading-plans"),
      aFlag("old-one", { declared: false }),
    );
    const { until, release } = held();
    backend.holds["DELETE /admin/features/old-one"] = until;
    open();
    const plans = await flagOf("reading-plans");
    const old = await flagOf("old-one");
    await press(old, "Delete Flag");
    await press(old, "Delete Flag");
    const description = plans.getByLabelText("Description");
    await userEvent.type(description, ", with friends");

    release();

    await waitFor(() =>
      expectNone(screen.queryByRole("region", { name: "old-one" })),
    );
    await waitFor(() =>
      expect(told("status")).toEqual(["old-one was deleted."]),
    );
    expectFocus(description);
    expect(backend.sent).toEqual(["DELETE /admin/features/old-one"]);
  });

  it("does not say that a flag was not saved when nobody knows, and looks again", async () => {
    const backend = aBackend();
    backend.refuses[`PUT ${FLAG}`] = 504;
    open();
    const flag = await flagOf("reading-plans");

    await userEvent.click(everyone(flag));

    await waitFor(() =>
      expect(told("alert")).toEqual([
        "We couldn’t confirm that reading-plans was saved. Check it here before you try again.",
      ]),
    );
    await waitFor(() =>
      expect(everyone(flag).getAttribute("aria-checked")).toBe("true"),
    );
  });

  it("can be turned back at once, without waiting for the lists to be read again", async () => {
    const backend = aBackend();
    open();
    const flag = await flagOf("reading-plans");
    await flag.findByText("No accounts pinned.");
    const never = held().until;
    backend.holds["GET /admin/features"] = never;
    backend.holds[`GET ${FLAG}/overrides`] = never;

    await userEvent.click(everyone(flag));
    await waitFor(() =>
      expect(told("status")).toEqual(["reading-plans was saved."]),
    );
    expect(everyone(flag).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(everyone(flag));

    await waitFor(() =>
      expect(everyone(flag).getAttribute("aria-checked")).toBe("false"),
    );
    expect(backend.sent).toHaveLength(2);
  });

  it("reads as disabled while a change is being saved", async () => {
    const backend = aBackend();
    const { until, release } = held();
    backend.holds[`PUT ${FLAG}`] = until;
    open();
    const flag = await flagOf("reading-plans");

    await userEvent.click(everyone(flag));
    expect(everyone(flag).getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(everyone(flag));
    release();

    await waitFor(() =>
      expect(everyone(flag).hasAttribute("aria-disabled")).toBe(false),
    );
    expect(backend.sent).toHaveLength(1);
  });

  it("keeps the flags and what is typed when they cannot be read again", async () => {
    const backend = aBackend();
    open();
    const flag = await flagOf("reading-plans");
    const description = flag.getByLabelText("Description") as HTMLInputElement;
    await retype(description, "Plans with friends");
    backend.refuses["GET /admin/features"] = 401;

    await userEvent.click(everyone(flag));

    await screen.findByText(
      "Could not load the flags again, so this may be old.",
    );
    expect(description.isConnected).toBe(true);
    expect(description.value).toBe("Plans with friends");
  });

  it("keeps what is typed, and the focus, while the change before it is saved", async () => {
    const backend = aBackend();
    backend.pins["reading-plans"] = [aPin("dana")];
    const saving = held();
    const unpinning = held();
    backend.holds[`PUT ${FLAG}`] = saving.until;
    backend.holds[`DELETE ${FLAG}/overrides/dana`] = unpinning.until;
    open();
    const flag = await flagOf("reading-plans");
    const description = flag.getByLabelText("Description") as HTMLInputElement;
    await userEvent.click(
      await flag.findByRole("button", { name: "Unpin dana@example.test" }),
    );
    await retype(description, "Plans{Enter}");
    await userEvent.type(description, " with friends");

    saving.release();
    unpinning.release();

    await waitFor(() => expect(told("status")).toHaveLength(1));
    await flag.findByText("No accounts pinned.");
    expect(description.value).toBe("Plans with friends");
    expectFocus(description);
  });

  it("offers nothing that cannot work on a flag nothing uses any more", async () => {
    const backend = aBackend(
      aFlag("old-one", { declared: false, enabled: false, rollout: 50 }),
    );
    backend.pins["old-one"] = [aPin("dana")];
    open();
    const old = await flagOf("old-one");

    old.getByText("Reading plans in the app");
    old.getByText("Off for everyone, with a rollout of 50%.");
    await old.findByRole("button", { name: "Unpin dana@example.test" });
    old.getByRole("button", { name: "Delete Flag" });
    expect(old.getAllByRole("button")).toHaveLength(2);
    expect(old.queryAllByRole("textbox")).toHaveLength(0);
    expect(old.queryAllByRole("switch")).toHaveLength(0);
  });
});
