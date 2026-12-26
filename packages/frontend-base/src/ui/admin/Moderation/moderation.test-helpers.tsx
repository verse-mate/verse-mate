import { expect } from "bun:test";
import { type ReactNode, useState } from "react";
import { act, apiAnswers, newTab, render } from "../../../test/dom";
import type { Item, Row } from "./moderationApi";

const { QueryClient, QueryClientProvider } = await import(
  "@tanstack/react-query"
);
const { PathnameContext } = await import(
  "next/dist/shared/lib/hooks-client-context.shared-runtime"
);
const { AppRouterContext } = await import(
  "next/dist/shared/lib/app-router-context.shared-runtime"
);
const { AdminFrame } = await import("../frame/AdminFrame");
const { SectionPage } = await import("../frame/SectionPage");
const { Moderation } = await import("./Moderation");
const { isModeration } = await import("./addresses");
const { KEYS } = await import("./moderationApi");

const MINUTE = 60_000;
const AN_AFTERNOON = Date.parse("2026-12-26T15:00:00.000Z");

const RealDate = Date;
let ahead = AN_AFTERNOON - RealDate.now();

globalThis.Date = class extends RealDate {
  constructor(...given: ConstructorParameters<typeof RealDate> | []) {
    if (given.length) super(...(given as [number]));
    else super(RealDate.now() + ahead);
  }
  static now() {
    return RealDate.now() + ahead;
  }
} as DateConstructor;

export const minutesPass = (minutes: number) => {
  ahead += minutes * MINUTE;
};

export const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * MINUTE).toISOString();

let made = 0;

export const newId = () => {
  made += 1;
  return `00000000-0000-4000-8000-${String(made).padStart(12, "0")}`;
};

export const anItem = (changes: Partial<Item> = {}): Item => ({
  id: newId(),
  state: "as-first-seen",
  kind: "refused",
  urgent: false,
  covered: false,
  opened_at: minutesAgo(20),
  sent_at: minutesAgo(20),
  person: {
    id: newId(),
    name: "Priya Nair",
    email: "priya.nair@example.test",
    picture: "https://pictures.example.test/priya.png",
    since: minutesAgo(200 * 24 * 60),
    stopped: null,
    hidden: null,
  },
  about_you: false,
  body: "The words of the comment",
  language: "en",
  rule: "violence",
  comment_gone_at: null,
  writer_left: false,
  published_since: null,
  seen_by_others: false,
  hidden_by_check: false,
  erased_at: null,
  reporters: 0,
  reports: [],
  before: [],
  earlier: [],
  decisions: [],
  choices: ["keep_refused", "publish"],
  asks_wrote: false,
  can_stop: true,
  ...changes,
});

export const named = (name: string): Partial<Item> => ({
  person: {
    ...(anItem().person as NonNullable<Item["person"]>),
    name,
    email: `${name.toLowerCase().replace(" ", ".")}@example.test`,
  },
});

export const aReported = (changes: Partial<Item> = {}): Item =>
  anItem({
    kind: "reported_comment",
    rule: null,
    seen_by_others: true,
    reporters: 1,
    reports: [{ reason: "insult", note: null, at: minutesAgo(5) }],
    choices: ["remove", "keep"],
    ...changes,
  });

export const decidedBy = (
  by: string,
  decision: Item["decisions"][number]["decision"],
  changes: Partial<Item["decisions"][number]> = {},
): Item["decisions"][number] => ({
  decision,
  by,
  wrote: null,
  stopped: false,
  at: minutesAgo(1),
  ...changes,
});

export const rowOf = (item: Item): Row => ({
  id: item.id,
  kind: item.kind,
  urgent: item.urgent,
  covered: item.covered,
  name: item.person?.name ?? null,
  rule: item.rule,
  reasons: [...new Set(item.reports.map(({ reason }) => reason))],
  opened_at: item.opened_at,
  decided_at: item.decisions[0]?.at ?? null,
  erased_at: item.erased_at,
  last: item.decisions[0] ?? null,
});

type Sent = { path: string; body: Record<string, unknown> };

export interface Backend {
  items: Item[];
  people: { stopped: object[]; hidden: object[] };
  fails: string[];
  failsWith: number;
  pageOfDecided: number;
  held?: { path: string; until: Promise<unknown> };
  sent: Sent[];
  decides?: (item: Item, body: Record<string, unknown>) => object | undefined;
}

export function aBackend(...items: Item[]): Backend {
  const backend: Backend = {
    items,
    people: { stopped: [], hidden: [] },
    fails: [],
    failsWith: 500,
    pageOfDecided: 50,
    sent: [],
  };
  const isDecided = ({ decisions }: Item) => decisions.length > 0;
  const waiting = () => backend.items.filter((item) => !isDecided(item));
  apiAnswers(async (address, init) => {
    const path = address.replace("/admin/moderation", "");
    if (init?.method === "POST")
      backend.sent.push({ path, body: JSON.parse(String(init.body)) });
    if (backend.held && path.startsWith(backend.held.path))
      await backend.held.until;
    if (backend.fails.some((part) => path.startsWith(part)))
      return Response.json({ code: "FAILED" }, { status: backend.failsWith });
    if (path === "/count")
      return Response.json({
        waiting: waiting().length,
        urgent: waiting().filter(({ urgent }) => urgent).length,
      });
    if (path === "/items")
      return Response.json({ items: waiting().map(rowOf) });
    if (path === "/people") return Response.json(backend.people);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (path === "/decided") {
      const search = String(body.search ?? "").toLowerCase();
      const found = backend.items
        .filter(isDecided)
        .filter(({ person }) =>
          `${person?.name} ${person?.email}`.toLowerCase().includes(search),
        )
        .map(rowOf);
      const from = Number(body.before || 0);
      const to = from + backend.pageOfDecided;
      return Response.json({
        items: found.slice(from, to),
        next: to < found.length ? String(to) : null,
      });
    }
    if (path.startsWith("/people/")) {
      const id = path.split("/")[2];
      const left = (people: object[]) =>
        people.filter((one) => (one as Row & { person: Row }).person.id !== id);
      backend.people = path.endsWith("/allow")
        ? { ...backend.people, stopped: left(backend.people.stopped) }
        : { ...backend.people, hidden: left(backend.people.hidden) };
      return Response.json({ success: true });
    }
    const [, , id, decisions] = path.split("/");
    const item = backend.items.find((candidate) => candidate.id === id);
    if (!item) return Response.json({ code: "NOT_FOUND" }, { status: 404 });
    if (!decisions) return Response.json(item);
    const answer = backend.decides?.(item, body);
    if (answer) return Response.json(answer);
    Object.assign(item, {
      state: `${item.state}+`,
      decisions: [
        decidedBy(
          "Sam Ortiz",
          body.decision as Item["decisions"][number]["decision"],
          {
            wrote: (body.wrote as boolean | undefined) ?? null,
            stopped: "stop_reason" in body,
            at: new Date().toISOString(),
          },
        ),
        ...item.decisions,
      ],
    });
    return Response.json({ applied: true, item });
  });
  return backend;
}

export function holding(backend: Backend, path: string) {
  let release = () => {};
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  backend.held = { path, until };
  return () =>
    act(async () => {
      backend.held = undefined;
      release();
      await until;
    });
}

export function openAdmin(address: string, width = 1440) {
  newTab().open(address);
  const { happyDOM } = globalThis as unknown as {
    happyDOM: { setViewport: (size: { width: number }) => void };
  };
  happyDOM.setViewport({ width });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  let shown = address;
  let go = (_: string) => {};

  function Page({ children }: { children: ReactNode }) {
    const [pathname, setPathname] = useState(address);
    shown = pathname;
    go = setPathname;
    const router = {
      push: setPathname,
      replace: setPathname,
      back: () => {},
      forward: () => {},
      refresh: () => {},
      prefetch: () => {},
    };
    return (
      <QueryClientProvider client={client}>
        <AppRouterContext.Provider value={router as never}>
          <PathnameContext.Provider value={pathname}>
            <AdminFrame>
              {isModeration(pathname) ? (
                <Moderation />
              ) : (
                <SectionPage title="Feature Flags">{children}</SectionPage>
              )}
            </AdminFrame>
          </PathnameContext.Provider>
        </AppRouterContext.Provider>
      </QueryClientProvider>
    );
  }

  render(
    <Page>
      <p>The flags</p>
    </Page>,
  );

  return {
    address: () => shown,
    go: (to: string) => act(async () => go(to)),
    aMinuteLater: () =>
      act(async () => {
        await client.refetchQueries({ queryKey: KEYS.count });
        await new Promise((resolve) => setTimeout(resolve, 5));
      }),
    client,
  };
}

const inShort = (element: Element | null) =>
  element && `<${element.tagName}> ${element.outerHTML.slice(0, 200)}`;

export function expectFocus(element: Element) {
  expect(inShort(document.activeElement)).toBe(inShort(element));
  expect(document.activeElement === element).toBe(true);
}

export const expectNone = (element: Element | null) =>
  expect(inShort(element)).toBeNull();
