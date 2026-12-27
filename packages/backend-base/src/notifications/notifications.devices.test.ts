import { afterEach, describe, expect, it } from "bun:test";
import {
  conn,
  forgetPeople,
  signedIn,
} from "../moderation/moderation.test-helpers";
import shared from "../shared/shared.plugin";
import { NotificationsRepository } from "./repository/notifications.repository";

afterEach(forgetPeople);

const repository = new NotificationsRepository(shared.store.db);
const TODAY = "2026-12-27";

const reached = async (userId: string) => {
  const [verse, broadcast] = await Promise.all([
    repository.listActiveTokensToNotify(TODAY),
    repository.listAllActiveTokens(),
  ]);
  const mine = (rows: { userId: string; token: string }[]) =>
    rows.filter((row) => row.userId === userId).map(({ token }) => token);
  return { verse: mine(verse), broadcast: mine(broadcast) };
};

const registering = async (...bodies: Record<string, unknown>[]) => {
  const reader = await signedIn();
  const token = `ExponentPushToken[${reader.id}]`;
  for (const body of bodies) {
    const { status } = await reader.call("PUT", "/notifications/device", {
      token,
      platform: "android",
      ...body,
    });
    expect(status).toBe(200);
  }
  const { friends_activity } = await conn()
    .selectFrom("device_tokens")
    .select("friends_activity")
    .where("token", "=", token)
    .where("deleted_at", "is", null)
    .executeTakeFirstOrThrow();
  return { token, friends_activity, ...(await reached(reader.id)) };
};

describe("what a device wants", () => {
  it("is the verse and the broadcasts when the app says nothing, as before", async () => {
    const { token, ...rest } = await registering({});
    expect(rest).toEqual({
      friends_activity: false,
      verse: [token],
      broadcast: [token],
    });
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])(
    "keeps the two choices apart: verse %p, friends %p",
    async (dailyVerse, friendsActivity) => {
      const { token, ...rest } = await registering(
        { dailyVerse: !dailyVerse, friendsActivity: !friendsActivity },
        { dailyVerse, friendsActivity },
      );
      const verse = dailyVerse ? [token] : [];
      expect(rest).toEqual({
        friends_activity: friendsActivity,
        verse,
        broadcast: verse,
      });
    },
  );
});
