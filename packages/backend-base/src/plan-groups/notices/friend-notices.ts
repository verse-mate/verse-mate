import { normalizeLanguageCode } from "../../lemmas/lemma-language";
import { profileHidden } from "../../moderation/people/public-profile";
import { NotificationsRepository } from "../../notifications/repository/notifications.repository";
import { ReadingPlansRepository } from "../../reading-plans/repository/reading-plans.repository";
import {
  ExpoPushClient,
  type PushClient,
} from "../../shared/notification/push-client";
import type { Conn, cache, db } from "../../shared/shared.plugin";
import { GroupAudience } from "../group-audience";
import type { News } from "./notice-jobs";
import { type Happening, noticeText } from "./notice-texts";

const A_DAY_MS = 24 * 60 * 60 * 1000;
const ANDROID_CHANNEL = "friends-activity";

type Place = { group_id: string; person_id: string; happening: Happening };

export class FriendNotices {
  constructor(
    private readonly database: db,
    private readonly cache: cache,
    private readonly push: PushClient = new ExpoPushClient(),
  ) {}

  private get conn() {
    return this.database.getOrCreateConnection();
  }

  private async placeOf(news: News): Promise<Place | undefined> {
    if (news.kind === "joined")
      return { ...news, happening: { kind: "joined" } };
    if (news.kind === "read")
      return { ...news, happening: { kind: "read", day: news.day_number } };
    const comment = await this.conn
      .selectFrom("comments")
      .innerJoin("plan_groups", "plan_groups.id", "comments.group_id")
      .select(["group_id", "author_id", "day_number", "host_id"])
      .where("comments.id", "=", news.comment_id)
      .where("state", "=", "published")
      .executeTakeFirst();
    const open =
      comment &&
      (await new GroupAudience(this.cache).isOpen(this.conn, comment.host_id));
    if (!open) return undefined;
    return {
      group_id: comment.group_id,
      person_id: comment.author_id,
      happening: { kind: "wrote", day: comment.day_number },
    };
  }

  async tell(news: News): Promise<void> {
    const place = await this.placeOf(news);
    const friend = place && (await friendIn(this.conn, place));
    if (!friend) return;
    const at = new Date();
    const asking = await devicesToTell(this.conn, place);
    const due = await takeTheDay(this.conn, [...peopleOf(asking)], at);
    const devices = asking.filter(({ user_id }) => due.has(user_id));
    if (devices.length === 0) return;

    const languageOf = (device: { preferred_language: string | null }) =>
      normalizeLanguageCode(device.preferred_language);
    const titles = await new ReadingPlansRepository(this.database).titles(
      friend.plan_id,
      devices.map(languageOf),
    );
    const answers = await this.push.send(
      devices.map((device) => ({
        to: device.token,
        title: titles.get(languageOf(device)) ?? friend.title,
        body: noticeText(
          device.preferred_language,
          friend.hidden ? null : friend.firstName,
          place.happening,
        ),
        channelId: ANDROID_CHANNEL,
        data: {
          type: "friends_activity",
          subscriptionId: device.subscription_id,
          slug: friend.slug,
          ...("day" in place.happening && { dayNumber: place.happening.day }),
        },
      })),
    );
    const reached = new Set(
      answers.filter(({ ok }) => ok).map(({ token }) => token),
    );
    const told = peopleOf(devices.filter(({ token }) => reached.has(token)));
    await giveBackTheDay(
      this.conn,
      [...due].filter((id) => !told.has(id)),
      at,
    );
    await new NotificationsRepository(this.database).softDeleteTokensByValues(
      answers
        .filter(({ error }) => error === "DeviceNotRegistered")
        .map(({ token }) => token),
    );
  }
}

const peopleOf = (devices: { user_id: string }[]) =>
  new Set(devices.map(({ user_id }) => user_id));

const friendIn = (conn: Conn, { group_id, person_id }: Place) =>
  conn
    .selectFrom("plan_group_members as member")
    .innerJoin("user", "user.id", "member.user_id")
    .innerJoin("plan_groups", "plan_groups.id", "member.group_id")
    .innerJoin("reading_plans", "reading_plans.plan_id", "plan_groups.plan_id")
    .select(["user.firstName", "plan_groups.plan_id"])
    .select(["reading_plans.title", "reading_plans.slug"])
    .select(profileHidden.as("hidden"))
    .where("member.group_id", "=", group_id)
    .where("member.user_id", "=", person_id)
    .where("member.left_at", "is", null)
    .executeTakeFirst();

const devicesToTell = (conn: Conn, { group_id, person_id }: Place) =>
  conn
    .selectFrom("plan_group_members as member")
    .innerJoin("user", "user.id", "member.user_id")
    .innerJoin("device_tokens as device", "device.user_id", "member.user_id")
    .select(["member.user_id", "member.subscription_id"])
    .select(["user.preferred_language", "device.token"])
    .where("member.group_id", "=", group_id)
    .where("member.user_id", "!=", person_id)
    .where("member.left_at", "is", null)
    .where("device.deleted_at", "is", null)
    .where("device.friends_activity", "=", true)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("user_blocks as block")
            .select("block.blocker_id")
            .where((eb) =>
              eb.or([
                eb.and([
                  eb("block.blocker_id", "=", person_id),
                  eb("block.blocked_id", "=", eb.ref("member.user_id")),
                ]),
                eb.and([
                  eb("block.blocked_id", "=", person_id),
                  eb("block.blocker_id", "=", eb.ref("member.user_id")),
                ]),
              ]),
            ),
        ),
      ),
    )
    .orderBy("member.user_id")
    .execute();

async function takeTheDay(conn: Conn, people: string[], at: Date) {
  if (people.length === 0) return new Set<string>();
  const rows = await conn
    .insertInto("plan_group_notices")
    .values(people.map((user_id) => ({ user_id, sent_at: at })))
    .onConflict((oc) =>
      oc
        .column("user_id")
        .doUpdateSet({ sent_at: at })
        .where(
          "plan_group_notices.sent_at",
          "<=",
          new Date(at.getTime() - A_DAY_MS),
        ),
    )
    .returning("user_id")
    .execute();
  return peopleOf(rows);
}

async function giveBackTheDay(conn: Conn, people: string[], at: Date) {
  if (people.length === 0) return;
  await conn
    .deleteFrom("plan_group_notices")
    .where("user_id", "in", people)
    .where("sent_at", "=", at)
    .execute();
}
