import type { api } from "backend-api";
import { authFetch } from "backend-api";

type Routes = typeof api.admin.moderation;

type Answer<T extends (...args: never[]) => Promise<{ data: unknown }>> =
  NonNullable<Awaited<ReturnType<T>>["data"]>;

export type Count = Answer<Routes["count"]["get"]>;
export type Row = Answer<Routes["items"]["get"]>["items"][number];
export type DecidedPage = Answer<Routes["decided"]["post"]>;
export type Item = Answer<ReturnType<Routes["items"]>["get"]>;
export type Decided = Item["decisions"][number];
export type DecisionName = Decided["decision"];
export type Restricted = Answer<Routes["people"]["get"]>;
export type Request = Parameters<
  ReturnType<Routes["items"]>["decisions"]["post"]
>[0];
export type Outcome = Answer<ReturnType<Routes["items"]>["decisions"]["post"]>;

const NOT_FOUND = 404;
const NO_ANSWER_FROM_US = 502;

class Answered extends Error {
  constructor(readonly status: number) {
    super(`Moderation answered ${status}`);
  }
}

export const whyNotSaved = (error: unknown) =>
  error instanceof Answered && error.status < NO_ANSWER_FROM_US
    ? "This wasn’t saved, and nothing changed. Try again."
    : "We couldn’t confirm that this was saved. Try again to find out.";

async function ask<T>(path: string, body?: object): Promise<T | null> {
  const response = await authFetch(
    `/admin/moderation${path}`,
    body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  if (response.status === NOT_FOUND) return null;
  if (!response.ok) throw new Answered(response.status);
  return response.json();
}

async function read<T>(path: string, body?: object): Promise<T> {
  const answer = await ask<T>(path, body);
  if (answer === null) throw new Error("Moderation has no such page");
  return answer;
}

export const readCount = () => read<Count>("/count");

export const readQueue = async () =>
  (await read<{ items: Row[] }>("/items")).items;

const ITEM_ID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

export const readItem = async (id: string) =>
  ITEM_ID.test(id) ? ask<Item>(`/items/${id}`) : null;

export const readDecided = (search: string, before: string) =>
  read<DecidedPage>("/decided", { search, before });

export const readRestricted = () => read<Restricted>("/people");

export const decide = (id: string, request: Request) =>
  ask<Outcome>(`/items/${id}/decisions`, request);

export const letCommentAgain = (personId: string) =>
  read(`/people/${personId}/allow`, {});

export const showAgain = (personId: string) =>
  read(`/people/${personId}/show`, {});

export const TRY_AGAIN_SOON = { retryDelay: 500 };

export const KEYS = {
  count: ["admin", "moderation", "count"],
  queue: ["admin", "moderation", "queue"],
  decided: ["admin", "moderation", "decided"],
  last: ["admin", "moderation", "last"],
  restricted: ["admin", "moderation", "restricted"],
  item: (id: string) => ["admin", "moderation", "item", id],
};
