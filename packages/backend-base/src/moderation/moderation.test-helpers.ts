import { faker } from "@faker-js/faker";
import { contractApp } from "../contract/contract-app";
import shared from "../shared/shared.plugin";
import type { CheckResult } from "./check/comment-check";
import {
  type CommentAudience,
  type CommentPlace,
  setCommentAudience,
} from "./comments/comment-audience";
import { visibleTo } from "./comments/comment-visibility";
import type { ModerationJobs } from "./moderation.jobs";
import { TERMS_VERSION } from "./moderation.rules";

export const conn = () => shared.store.db.getOrCreateConnection();

let people: string[] = [];
let emails: string[] = [];
let place: Promise<CommentPlace> | null = null;

export function somewhere() {
  place ??= aSharedPlanDay();
  return place;
}

async function aSharedPlanDay(): Promise<CommentPlace> {
  const host = await person();
  const { plan_id } = await conn()
    .selectFrom("reading_plans")
    .select("plan_id")
    .where("slug", "=", "hope")
    .executeTakeFirstOrThrow();
  const { id } = await conn()
    .insertInto("plan_groups")
    .values({
      plan_id,
      start_date: new Date().toISOString().slice(0, 10),
      host_id: host.id,
      invite_code: crypto.randomUUID().replaceAll("-", "").slice(0, 16),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { group_id: id, day_number: 1 };
}

export async function person(
  fields: {
    firstName?: string;
    lastName?: string;
    is_admin?: boolean;
    imageSrc?: string;
    password?: string;
  } = {},
) {
  const row = await conn()
    .insertInto("user")
    .values({
      email: `moderation-${faker.string.uuid()}@example.test`,
      firstName: "Reader",
      lastName: "Test",
      emailVerified: true,
      ...fields,
    })
    .returning(["id", "email", "firstName", "lastName"])
    .executeTakeFirstOrThrow();
  people.push(row.id);
  emails.push(row.email);
  return row;
}

export async function forgetPeople() {
  if (people.length === 0) return;
  await conn()
    .deleteFrom("moderation_items")
    .where((eb) =>
      eb.or([eb("subject_id", "in", people), eb("kept_email", "in", emails)]),
    )
    .execute();
  await conn()
    .deleteFrom("plan_groups")
    .where("host_id", "in", people)
    .execute();
  const runs = conn()
    .selectFrom("user_reading_plans")
    .select("subscription_id")
    .where("user_id", "in", people);
  await conn()
    .deleteFrom("user_reading_plan_progress")
    .where("subscription_id", "in", runs)
    .execute();
  await conn()
    .deleteFrom("user_reading_days")
    .where("user_id", "in", people)
    .execute();
  await conn()
    .deleteFrom("user_reading_plans")
    .where("user_id", "in", people)
    .execute();
  await conn().deleteFrom("user").where("id", "in", people).execute();
  people = [];
  emails = [];
  place = null;
}

export const PASSWORD = "Moderation1234";
const app = contractApp();

async function request(
  method: string,
  path: string,
  {
    token,
    body,
    headers,
  }: {
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
) {
  const response = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        ...headers,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as any };
}

export const signedOut = (
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => request(method, path, { body, headers });

export async function signedIn(fields: Parameters<typeof person>[0] = {}) {
  const row = await person({
    ...fields,
    password: await Bun.password.hash(PASSWORD, {
      algorithm: "bcrypt",
      cost: 4,
    }),
  });
  const login = await request("POST", "/auth/login", {
    body: { email: row.email, password: PASSWORD },
  });
  const token = login.body.accessToken as string;
  if (!token) throw new Error("login failed");
  return {
    ...row,
    call: (method: string, path: string, body?: unknown) =>
      request(method, path, { token, body }),
  };
}

export async function published(
  author: { id: string },
  body = "words",
  fields: { agoMs?: number } = {},
) {
  const at = new Date(Date.now() - (fields.agoMs ?? 0));
  const { id } = await conn()
    .insertInto("comments")
    .values({
      ...(await somewhere()),
      author_id: author.id,
      body,
      state: "published",
      created_at: at,
      published_at: at,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

export const seenBy = async (viewer: { id: string }) => {
  const rows = await conn()
    .selectFrom("comments")
    .select("id")
    .where(visibleTo(viewer.id))
    .where("author_id", "in", people)
    .orderBy("created_at")
    .execute();
  return rows.map(({ id }) => id);
};

export async function agree(userId: string, version = TERMS_VERSION) {
  await conn()
    .insertInto("terms_agreements")
    .values({ user_id: userId, version })
    .execute();
}

export async function stop(userId: string, reason = "insults") {
  await conn()
    .insertInto("comment_stops")
    .values({ user_id: userId, reason })
    .execute();
}

export async function writer() {
  const reader = await person();
  await agree(reader.id);
  return reader;
}

export function conversationOf(...members: { id: string }[]) {
  const inside = new Set(members.map(({ id }) => id));
  const announced: string[] = [];
  const audience: CommentAudience = {
    isIn: async (_conn, personId) => inside.has(personId),
    canWrite: async (_conn, authorId) => inside.has(authorId),
    canSee: async (_conn, viewerId, { author_id }) =>
      inside.has(viewerId) && members.some(({ id }) => id === author_id),
    canSeePerson: async (_conn, viewerId, personId) =>
      inside.has(viewerId) && inside.has(personId),
    before: async (held, { id, created_at }, limit) => {
      const rows = await held
        .selectFrom("comments")
        .select("id")
        .where("author_id", "in", [...members.map((member) => member.id)])
        .where("state", "=", "published")
        .where("id", "!=", id)
        .where("created_at", "<", created_at)
        .orderBy("created_at", "desc")
        .limit(limit)
        .execute();
      return rows.map((row) => row.id).reverse();
    },
    publishedSince: async (held, { author_id, created_at }) => {
      const later = await held
        .selectFrom("comments")
        .select("created_at")
        .where("author_id", "=", author_id)
        .where("state", "=", "published")
        .where("created_at", ">", created_at)
        .orderBy("created_at", "desc")
        .executeTakeFirst();
      return later?.created_at ?? null;
    },
    announce: async (commentId) => void announced.push(commentId),
  };
  setCommentAudience(audience);
  return {
    announced,
    leave: (member: { id: string }) => inside.delete(member.id),
  };
}

export function answering(
  ...results: (CheckResult | CheckResult["outcome"])[]
) {
  const read: { text: string; before: string[] }[] = [];
  return {
    read,
    check: {
      read: async (text: string, before: string[] = []) => {
        read.push({ text, before });
        const next = results.length > 1 ? results.shift() : results[0];
        return typeof next === "string" ? full(next) : (next as CheckResult);
      },
    },
  };
}

const full = (outcome: CheckResult["outcome"]): CheckResult => {
  if (outcome === "refuse") return { outcome, rule: "insult", language: "en" };
  if (outcome === "help") return { outcome, rule: null, language: "en" };
  return outcome === "wait" ? { outcome } : { outcome, language: "en" };
};

export function recordedJobs() {
  const queued: [keyof ModerationJobs, string][] = [];
  const jobs: ModerationJobs = {
    checkAgain: async (id) => void queued.push(["checkAgain", id]),
    checkReport: async (id) => void queued.push(["checkReport", id]),
    tellTeam: async (id) => void queued.push(["tellTeam", id]),
  };
  return { queued, jobs };
}

export const commentRow = (id: string) =>
  conn()
    .selectFrom("comments")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();

export const commentsBy = (userId: string) =>
  conn()
    .selectFrom("comments")
    .selectAll()
    .where("author_id", "=", userId)
    .orderBy("created_at")
    .execute();

export const itemsAbout = (userId: string) =>
  conn()
    .selectFrom("moderation_items")
    .selectAll()
    .where("subject_id", "=", userId)
    .orderBy("opened_at")
    .execute();
