import { afterAll, afterEach, expect, spyOn } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

export const ADMIN_ORIGIN = "https://admin.example.test";

GlobalRegistrator.register({ url: `${ADMIN_ORIGIN}/` });

export const { act, cleanup, render, screen, waitFor, within } = await import(
  "@testing-library/react"
);
export const { userEvent } = await import("@testing-library/user-event");

let wentTo: string[] = [];

function goTo(address: string) {
  wentTo.push(address);
}

function show(address: string) {
  const url = new URL(address, ADMIN_ORIGIN);
  wentTo = [];
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: {
      get href() {
        return url.href;
      },
      set href(next: string) {
        goTo(next);
      },
      origin: url.origin,
      protocol: url.protocol,
      host: url.host,
      pathname: url.pathname,
      search: url.search,
      assign: goTo,
      replace: goTo,
    },
  });
}

export interface Tab {
  open: (address: string) => void;
  leftFor: () => string | null;
  wentThrough: () => string[];
}

export function newTab(): Tab {
  if (!GlobalRegistrator.isRegistered) {
    throw new Error(
      "Each file needs a page of its own: run the tests with `bun run test`",
    );
  }
  const kept = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  return {
    open: (address) => {
      cleanup();
      Object.defineProperty(globalThis, "sessionStorage", {
        configurable: true,
        value: sessionStorage,
      });
      show(address);
    },
    leftFor: () => wentTo.at(-1) ?? null,
    wentThrough: () => wentTo,
  };
}

type Answered = Response | undefined;

export type Answer = (
  path: string,
  init?: RequestInit,
) => Answered | Promise<Answered>;

const network = spyOn(globalThis, "fetch");

export function apiAnswers(answer: Answer) {
  network.mockImplementation((async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const { pathname, search } = new URL(
      input instanceof Request ? input.url : input,
    );
    const response = await answer(pathname + search, init);
    if (!response) throw new Error(`Nothing answers ${pathname}${search}`);
    return response;
  }) as unknown as typeof fetch);
}

const inShort = (element: Element | null) =>
  element && `<${element.tagName}> ${element.outerHTML.slice(0, 200)}`;

export function expectFocus(element: Element) {
  expect(inShort(document.activeElement)).toBe(inShort(element));
  expect(document.activeElement === element).toBe(true);
}

export const expectNone = (element: Element | null) =>
  expect(inShort(element)).toBeNull();

afterEach(() => {
  cleanup();
  network.mockReset();
  localStorage.clear();
  for (const cookie of document.cookie.split("; ")) {
    document.cookie = `${cookie.split("=")[0]}=; path=/; max-age=0`;
  }
});

afterAll(async () => {
  network.mockRestore();
  await GlobalRegistrator.unregister();
});
