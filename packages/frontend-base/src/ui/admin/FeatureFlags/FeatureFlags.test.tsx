import { describe, expect, it } from "bun:test";
import {
  apiAnswers,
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
    sent: [] as string[],
  };
  apiAnswers((path, init) => {
    const method = init?.method ?? "GET";
    const [, , , key, , userId] = path.split("/");
    const refusal = backend.refuses[`${method} ${path}`];
    if (method !== "GET")
      backend.sent.push([method, path, init?.body].filter(Boolean).join(" "));
    if (refusal) return refused(refusal);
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
  });
  return backend;
}

const open = () => openSection("/admin/feature-flags", <FeatureFlags />);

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

    await retype(rollout, "101{Enter}");
    flag.getByText("Write a whole number from 0 to 100.");
    expect(document.activeElement).toBe(rollout);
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
      [500, "nobody@example.test was not pinned. Try again."],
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
    expect(coach.queryByText("No accounts pinned.")).toBeNull();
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

    await waitFor(() =>
      expect(flag.queryByText("dana@example.test")).toBeNull(),
    );
    expect(document.activeElement).toBe(
      flag.getByRole("heading", { name: /Pinned accounts/ }),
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
      expect(screen.queryByRole("region", { name: "old-one" })).toBeNull(),
    );
    expect(backend.sent).toEqual(["DELETE /admin/features/old-one"]);
    expect(told("status")).toEqual(["old-one was deleted."]);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("says that the flags did not load", async () => {
    const backend = aBackend();
    backend.refuses["GET /admin/features"] = 500;
    open();

    await screen.findByText("Could not load the flags.");
  });
});
